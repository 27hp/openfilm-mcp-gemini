import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { assertInsideWorkbench, isInside, WORKBENCH_ROOT } from './config.mjs';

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

function copyInputs(source, target) {
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    const to = target && join(target, name);
    const stat = lstatSync(from);
    if (stat.isSymbolicLink()) throw new Error('副本不能包含符号链接或目录联接。');
    if (name.toLowerCase() === metadata) {
      if (!stat.isDirectory() || lstatSync(join(from, 'media-links.json'), { throwIfNoEntry: false })) {
        throw new Error('副本不能包含外部素材引用。');
      }
      const settings = join(from, 'settings.json');
      if (lstatSync(settings, { throwIfNoEntry: false })) {
        independentFile(settings);
        if (to) {
          mkdirSync(to);
          copyFileSync(settings, join(to, 'settings.json'), constants.COPYFILE_EXCL);
        }
      }
    } else if (stat.isDirectory()) {
      if (to) mkdirSync(to);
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
