import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertInsideWorkbench, isInside, OPENFILM_DIR, WORKBENCH_ROOT } from './config.mjs';
import { MEDIA_LINKS, projectMedia } from './media-links.mjs';
import { digest, projectCopyInfo, sessionRoot } from './project-copy.mjs';

const fixtureRoot = join(WORKBENCH_ROOT, 'tests', '.tmp');
const metadata = '.openfilm';
const receipt = join(metadata, 'review-copy.json');

function independentFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('副本只允许独立文件，不能使用链接。');
  return path;
}

const filmHash = (folder) => createHash('sha256')
  .update(readFileSync(independentFile(join(folder, 'film.html')))).digest('hex');

function mediaLinksInput(project) {
  const path = join(project, MEDIA_LINKS);
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  independentFile(path);
  const { entries } = projectMedia(project);
  return {
    data: Buffer.from(`${JSON.stringify(entries, null, 2)}\n`),
    // Studio enumerates virtual references while walking their physical parent directories.
    aliasParents: entries.map(({ name }) => posix.dirname(name)),
  };
}

function copyInputs(source, target) {
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    const to = target && join(target, name);
    const stat = lstatSync(from);
    if (stat.isSymbolicLink()) throw new Error('副本不能包含符号链接或目录联接。');
    if (name.toLowerCase() === metadata) {
      if (!stat.isDirectory()) throw new Error('副本工程元数据目录无效。');
      const mediaLinks = mediaLinksInput(source);
      if (mediaLinks && target) {
        mkdirSync(dirname(join(target, MEDIA_LINKS)), { recursive: true });
        writeFileSync(join(target, MEDIA_LINKS), mediaLinks.data, { flag: 'wx', mode: 0o600 });
        for (const parent of mediaLinks.aliasParents) mkdirSync(join(target, parent), { recursive: true });
      }
      const settings = join(from, 'settings.json');
      if (lstatSync(settings, { throwIfNoEntry: false })) {
        independentFile(settings);
        if (to) {
          mkdirSync(to, { recursive: true });
          copyFileSync(settings, join(to, 'settings.json'), constants.COPYFILE_EXCL);
        }
      }
    } else if (stat.isDirectory()) {
      if (to) mkdirSync(to, { recursive: true });
      copyInputs(from, to);
    } else {
      independentFile(from);
      if (to) copyFileSync(from, to, constants.COPYFILE_EXCL);
    }
  }
}

/** Publish an editable copy without reusing the temporary project's identity or history. */
export function saveReviewCopy({ folder, library, rev }) {
  if (typeof folder !== 'string' || !isAbsolute(folder) || typeof library !== 'string' || !isAbsolute(library) ||
      typeof rev !== 'string' || !/^[0-9a-f]{16}$/i.test(rev)) {
    throw new Error('需要联调工程、工作台项目库和有效工程版本。');
  }
  const source = assertInsideWorkbench({ data: fixtureRoot }, folder, '联调工程');
  const sourceLibrary = dirname(source);
  const fixture = dirname(sourceLibrary);
  const name = basename(source);
  const run = basename(fixture);
  if (dirname(fixture) !== fixtureRoot || !/^gemini-live-[\w-]+$/.test(run) || basename(sourceLibrary) !== 'Projects' ||
      !['TrailerVerify', 'Synthetic Gemini'].includes(name)) {
    throw new Error('只允许从本轮临时联调工程保存副本。');
  }
  const destination = assertInsideWorkbench({ data: library }, library, '工作台项目库');
  const destinationStat = lstatSync(destination, { throwIfNoEntry: false });
  if (isInside(fixture, destination) || (destinationStat && !destinationStat.isDirectory())) {
    throw new Error('需要独立的工作台项目库。');
  }
  const revision = rev.toLowerCase();
  const hash = filmHash(source);
  if (hash.slice(0, 16) !== revision) throw new Error('联调工程版本已变化，请刷新后重试。');

  const scope = { data: destination };
  const saved = join(destination, `${name}-Review-${run.slice('gemini-live-'.length)}-${revision}`);
  const identity = JSON.stringify({ run, name, rev: revision });
  const existing = () => {
    const stat = lstatSync(saved, { throwIfNoEntry: false });
    if (!stat) return false;
    const marker = assertInsideWorkbench(scope, join(saved, receipt), '工作台副本');
    if (!stat.isDirectory() || !lstatSync(marker, { throwIfNoEntry: false }) ||
        readFileSync(independentFile(marker), 'utf8') !== identity) {
      throw new Error('已有同名工程，未覆盖。');
    }
    independentFile(join(saved, 'film.html'));
    copyInputs(saved);
    return true;
  };
  if (existing()) {
    copyInputs(source);
    return saved;
  }

  mkdirSync(destination, { recursive: true });
  const staging = mkdtempSync(join(destination, '.review-copy-'));
  try {
    copyInputs(source, staging);
    if (filmHash(staging) !== hash || filmHash(source) !== hash) {
      throw new Error('复制时联调工程版本已变化，请刷新后重试。');
    }
    mkdirSync(join(staging, metadata), { recursive: true });
    writeFileSync(join(staging, receipt), identity, { flag: 'wx' });
    if (!existing()) {
      try {
        renameSync(staging, saved);
      } catch (error) {
        // Another save may have published this same revision while it was being copied.
        if (!existing()) throw error;
      }
    }
    return saved;
  } finally {
    rmSync(assertInsideWorkbench(scope, staging, '临时副本'), { recursive: true, force: true });
  }
}

const reviewIdPattern = /^review-[a-zA-Z0-9_-]{6}$/;
const savedMetadataFiles = ['settings.json', 'subtitles.json'];

function safeProjectName(name) {
  if (typeof name !== 'string' || !name || name !== name.trim() || name === '.' || name === '..' ||
      name.startsWith('.') || name.endsWith('.') || basename(name) !== name ||
      /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
    throw new Error('无效的工程名。');
  }
  return name;
}

function resolveReviewCopy({ copyId, copy }) {
  const givenId = copyId !== undefined && copyId !== null;
  const givenCopy = copy !== undefined && copy !== null;
  if (givenId && givenCopy) throw new Error('请选择一个本机工程副本。');
  let id = null;
  let expectedFolder = null;
  if (givenId) {
    if (typeof copyId !== 'string') throw new Error('无效的本机副本。');
    id = copyId;
  } else if (givenCopy) {
    if (typeof copy === 'string') {
      if (reviewIdPattern.test(copy)) id = copy;
      else if (isAbsolute(copy)) {
        const folder = resolve(copy);
        const rel = relative(resolve(sessionRoot), folder);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('请选择工作台内的本机工程副本。');
        const seg = rel.split(/[\\/]/)[0];
        if (!reviewIdPattern.test(seg)) throw new Error('请选择工作台内的本机工程副本。');
        id = seg;
        expectedFolder = folder;
      } else {
        throw new Error('无效的本机副本。');
      }
    } else if (typeof copy === 'object') {
      const dataDir = typeof copy.paths?.data === 'string' && isAbsolute(copy.paths.data) ? resolve(copy.paths.data) : null;
      if (dataDir) {
        if (resolve(dirname(dataDir)) !== resolve(sessionRoot) || !reviewIdPattern.test(basename(dataDir))) {
          throw new Error('请选择工作台内的本机工程副本。');
        }
        id = basename(dataDir);
      } else if (typeof copy.folder === 'string' && isAbsolute(copy.folder)) {
        const folder = resolve(copy.folder);
        const rel = relative(resolve(sessionRoot), folder);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('请选择工作台内的本机工程副本。');
        const seg = rel.split(/[\\/]/)[0];
        if (!reviewIdPattern.test(seg)) throw new Error('请选择工作台内的本机工程副本。');
        id = seg;
        expectedFolder = folder;
      } else {
        throw new Error('请选择要保存的本机副本。');
      }
      if (typeof copy.folder === 'string' && isAbsolute(copy.folder)) expectedFolder = resolve(copy.folder);
    } else {
      throw new Error('请选择要保存的本机副本。');
    }
  } else {
    throw new Error('请选择要保存的本机副本。');
  }
  if (!reviewIdPattern.test(id)) throw new Error('无效的本机副本。');
  const info = projectCopyInfo(id);
  if (expectedFolder) {
    const folder = resolve(info.folder);
    const copyRoot = resolve(info.paths.data);
    if (expectedFolder !== folder && expectedFolder !== copyRoot) throw new Error('副本信息不匹配。');
  }
  return { copyId: id, info };
}

function listCopyInputs(source) {
  const files = [];
  const dirs = new Set();
  const walk = (dir, relPrefix) => {
    for (const name of readdirSync(dir)) {
      const from = join(dir, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const stat = lstatSync(from);
      if (stat.isSymbolicLink()) throw new Error('副本不能包含符号链接或目录联接。');
      if (name.toLowerCase() === metadata) {
        if (!stat.isDirectory()) throw new Error('副本工程元数据目录无效。');
        const mediaLinks = mediaLinksInput(dir);
        if (mediaLinks) {
          const { data, aliasParents } = mediaLinks;
          files.push({
            rel: posix.join(relPrefix, MEDIA_LINKS), data, size: data.length,
            hash: createHash('sha256').update(data).digest('hex'),
          });
          for (const parent of aliasParents) dirs.add(posix.join(relPrefix, parent));
        }
        for (const file of savedMetadataFiles) {
          const path = join(from, file);
          const fileStat = lstatSync(path, { throwIfNoEntry: false });
          if (!fileStat) continue;
          independentFile(path);
          files.push({ rel: `${rel}/${file}`, from: path, size: Number(fileStat.size), hash: digest(path) });
        }
      } else if (stat.isDirectory()) {
        dirs.add(rel);
        walk(from, rel);
      } else {
        independentFile(from);
        files.push({ rel, from, size: Number(stat.size), hash: digest(from) });
      }
    }
  };
  walk(source, '');
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, dirs: [...dirs].sort() };
}

function fingerprintInputs({ files, dirs }) {
  const hash = createHash('sha256');
  for (const dir of dirs) hash.update(`d:${dir}\0`);
  for (const file of files) hash.update(`f:${file.rel}:${file.hash}\0`);
  return hash.digest('hex');
}

function nextProjectName(library, baseName) {
  const free = (name) => !lstatSync(join(library, name), { throwIfNoEntry: false });
  if (free(baseName)) return { name: baseName, path: join(library, baseName) };
  const first = `${baseName}-剪辑版`;
  if (free(first)) return { name: first, path: join(library, first) };
  for (let n = 2; n < 10000; n++) {
    const name = `${baseName}-剪辑版-${n}`;
    if (free(name)) return { name, path: join(library, name) };
  }
  throw new Error('已有同名工程，未覆盖。');
}

async function defaultLibraryRoot() {
  try {
    const loc = await import(pathToFileURL(join(OPENFILM_DIR, 'src/locations.mjs')).href);
    const dir = loc.libraryRoot?.();
    if (typeof dir === 'string' && isAbsolute(dir)) return resolve(dir);
  } catch { /* not installed */ }
  throw new Error('找不到 OpenFilm 默认工程库。');
}

/** Save a review copy's independent project files into the daily OpenFilm Projects library without overwriting. */
export async function saveCopyAsProject({ copyId, copy, library, name } = {}) {
  const { copyId: id, info } = resolveReviewCopy({ copyId, copy });
  const baseName = safeProjectName(name === undefined || name === null ? info.name : name);
  const copyRoot = assertInsideWorkbench({ data: sessionRoot }, info.paths.data, '本机副本');
  const source = assertInsideWorkbench({ data: copyRoot }, info.folder, '本机副本');
  const sourceStat = lstatSync(source, { throwIfNoEntry: false });
  if (!sourceStat || sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new Error('请选择有效的本机工程副本。');
  }
  let libraryPath;
  if (library === undefined || library === null) libraryPath = await defaultLibraryRoot();
  else {
    if (typeof library !== 'string' || !isAbsolute(library)) throw new Error('需要独立的工作台项目库。');
    libraryPath = resolve(library);
  }
  libraryPath = assertInsideWorkbench({ data: libraryPath }, libraryPath, '工作台项目库');
  if (isInside(sessionRoot, libraryPath) || isInside(libraryPath, source) || isInside(source, libraryPath)) {
    throw new Error('需要独立的工作台项目库。');
  }
  const libraryStat = lstatSync(libraryPath, { throwIfNoEntry: false });
  if (libraryStat && !libraryStat.isDirectory()) throw new Error('需要独立的工作台项目库。');

  const initial = listCopyInputs(source);
  const initialFingerprint = fingerprintInputs(initial);
  const totalBytes = initial.files.reduce((sum, file) => sum + file.size, 0);

  mkdirSync(libraryPath, { recursive: true });
  const staging = mkdtempSync(join(libraryPath, '.copy-save-'));
  const scope = { data: libraryPath };
  try {
    for (const dir of initial.dirs) {
      const target = assertInsideWorkbench(scope, join(staging, dir), '临时副本');
      mkdirSync(target, { recursive: true });
    }
    for (const file of initial.files) {
      const target = assertInsideWorkbench(scope, join(staging, file.rel), '临时副本');
      mkdirSync(dirname(target), { recursive: true });
      if (file.data) writeFileSync(target, file.data, { flag: 'wx', mode: 0o600 });
      else copyFileSync(file.from, target, constants.COPYFILE_EXCL);
      if (digest(target) !== file.hash) throw new Error('复制时副本内容发生变化，请刷新后重试。');
    }
    const after = listCopyInputs(source);
    if (fingerprintInputs(after) !== initialFingerprint) throw new Error('复制时副本内容发生变化，请刷新后重试。');

    let saved;
    for (let attempt = 0; ; attempt++) {
      const candidate = nextProjectName(libraryPath, baseName);
      try {
        renameSync(staging, candidate.path);
        saved = candidate;
        break;
      } catch (error) {
        const collision = lstatSync(candidate.path, { throwIfNoEntry: false });
        if (attempt < 100 && collision && ['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error?.code)) continue;
        throw error;
      }
    }
    return {
      folder: saved.path,
      name: saved.name,
      library: libraryPath,
      copyId: id,
      files: initial.files.map((file) => file.rel),
      bytes: totalBytes,
      renamed: saved.name !== baseName,
    };
  } finally {
    rmSync(assertInsideWorkbench(scope, staging, '临时副本'), { recursive: true, force: true });
  }
}
