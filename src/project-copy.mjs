import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fstatSync, renameSync, writeSync } from 'node:fs';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync, openSync, readSync, closeSync } from 'node:fs';
import { copyFile, open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, relative, sep } from 'node:path';
import { assertInsideWorkbench, dataPaths, isInside, OPENFILM_DIR, WORKBENCH_ROOT } from './config.mjs';
import { ASSET_PATTERN, MEDIA_LINKS, sourceMediaLinks, syncProjectMedia } from './media-links.mjs';
import { desktopStudio } from './desktop-target.mjs';
import { inspectStudio, openInStudio, pidAlive, studioApi } from './studio.mjs';
import { isEditableCodePath } from '../plugin/web-ai-bridge/core/capabilities.mjs';

export const sessionRoot = join(WORKBENCH_ROOT,'data','sessions');
const sessions = new WeakSet();
export const isProjectSession = session => sessions.has(session);
export function digest(path) {
  const fd=openSync(path,'r'), hash=createHash('sha256'), buffer=Buffer.allocUnsafe(1024*1024);
  try {
    let n;
    while ((n=readSync(fd,buffer,0,buffer.length,null))) hash.update(buffer.subarray(0,n));
    return hash.digest('hex');
  } finally { closeSync(fd); }
}
const patterns = {
  assets: ASSET_PATTERN,
  scenes: /\.(?:html?|js|mjs|css|svg|json|glsl|wgsl)$/i,
  mg: /\.(?:html?|js|mjs|css|svg|json|glsl|wgsl)$/i,
  titles: /\.(?:html?|js|mjs|css|svg|json|glsl|wgsl)$/i,
  shared: /\.(?:js|mjs|css|svg|json|glsl|wgsl|png|webp|jpe?g|woff2?|ttf|otf)$/i,
  transitions: /\.html$/i,
  saved: /\.(?:html|js|css|json|txt|svg|png|webp|jpe?g|woff2?|ttf|otf)$/i,
};
const AUXILIARY_FILE = /\.(?:html?|js|mjs|cjs|ts|tsx|jsx|py|sh|ps1|css|svg|json|jsonl|yaml|yml|toml|xml|csv|md|txt|vtt|glsl|wgsl|vert|frag|wasm|glb|gltf|obj|mtl|hdr|png|webp|jpe?g|gif|ico|woff2?|ttf|otf)$/i;
const DESKTOP_EDITABLE = new Set([MEDIA_LINKS, 'film.html', 'captions.vtt', '.openfilm/settings.json', '.openfilm/subtitles.json']);
const isMutableCopyFile = (rel) => DESKTOP_EDITABLE.has(rel) || isEditableCodePath(rel);
// OpenFilm Studio's `makeFolder` writes an empty `.gitkeep` inside user-created folders under `assets/`.
function isEmptyAssetsGitkeep(folder, rel, importing = false) {
  if (!/^assets\/(?:[^/]+\/)*\.gitkeep$/.test(rel)) return false;
  const st = lstatSync(join(folder, rel), { bigint: true, throwIfNoEntry: false });
  return Boolean(st && !st.isSymbolicLink() && st.isFile() && st.size === 0n && (importing || st.nlink === 1n));
}

// OpenFilm Desktop records exports written into the project folder inside `.openfilm/exported.json`
// (`plugins/film/server/exported.mjs`), and `openfilm film render` / Publish writes `<name>.(mp4|webm|mov|m4v)` beside `film.html`.
function readNotedOpenfilmExports(folder) {
  try {
    const raw = JSON.parse(readFileSync(join(folder, '.openfilm', 'exported.json'), 'utf8'));
    if (!Array.isArray(raw?.exports)) return [];
    const out = [];
    for (const item of raw.exports) {
      if (!item || typeof item.path !== 'string' || !item.path || isAbsolute(item.path)) continue;
      if (item.path.includes('\\') || item.path.startsWith('.openfilm/')) continue;
      const parts = item.path.split('/');
      if (parts.some((p) => !p || p === '.' || p === '..')) continue;
      if (item.folder === true) {
        out.push({ path: item.path, folder: true });
      } else if (typeof item.size === 'number' && Number.isSafeInteger(item.size) && item.size >= 0) {
        out.push({ path: item.path, size: item.size });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function isOpenfilmExportFile(folder, projectName, rel, notedExports) {
  if (/\.html?$/i.test(rel) || rel.startsWith('assets/') || rel.startsWith('saved/') || rel.startsWith('transitions/')) {
    return false;
  }
  const st = lstatSync(join(folder, rel), { bigint: true, throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile() || st.nlink !== 1n) return false;
  if (!rel.includes('/')) {
    const m = /^(.+)\.(mp4|webm|mov|m4v)$/i.exec(rel);
    if (m && m[1] === projectName) return true;
  }
  for (const entry of notedExports) {
    if (entry.folder === true) {
      if (rel.startsWith(entry.path + '/')) return true;
    } else if (rel === entry.path && Number(st.size) === entry.size) {
      return true;
    }
  }
  return false;
}
const WHITE_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>White</title>
<style>html, body { margin: 0; height: 100%; background: #fff; }</style>
</head>
<body>
<script>
/* a still white picture, under a dip to white (OpenFilm Studio's Transitions) */
window.film = { frame() {} };
</script>
</body>
</html>
`;

function checkSource(rel, before, after) {
  if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
    throw Error('复制中原工程的「' + rel + '」发生变化，请停止编辑后重试。');
  }
}

function checkTarget(rel, source, target) {
  if (!target.isFile() || target.isSymbolicLink() || target.size !== source.size) {
    throw Error('工程中的「' + rel + '」未能写为独立副本，请检查目标磁盘后重试。');
  }
}

function copySourceSync({ rel, stat }, from, path) {
  const fd = openSync(from(rel), 'r');
  const hash = createHash('sha256');
  let out;
  try {
    checkSource(rel, stat, fstatSync(fd, { bigint: true }));
    out = openSync(path, 'wx');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = readSync(fd, buffer, 0, buffer.length, null))) {
      hash.update(buffer.subarray(0, n));
      for (let pos = 0; pos < n;) {
        const written = writeSync(out, buffer, pos, n - pos);
        if (!written) throw Error('工程副本写入失败。');
        pos += written;
      }
    }
    checkSource(rel, stat, fstatSync(fd, { bigint: true }));
    checkTarget(rel, stat, fstatSync(out, { bigint: true }));
    return hash.digest('hex');
  } finally {
    try { if (out !== undefined) closeSync(out); } finally { closeSync(fd); }
  }
}

// Copy only the project inventory. External media is represented by a validated manifest.
export function prepareProjectCopy(source) {
  const inventory = listProjectCopySource(source);
  const { source: resolvedSource, hasFilm, files: sourceFiles, from } = inventory;
  const files = [];
  assertInsideWorkbench({data:WORKBENCH_ROOT},sessionRoot);
  mkdirSync(sessionRoot,{recursive:true});
  const paths = dataPaths(mkdtempSync(join(sessionRoot,'review-')));
  const name = basename(resolvedSource);
  const folder = join(paths.library,name);
  try {
    for (const item of sourceFiles) {
      const { rel } = item;
      const path = assertInsideWorkbench(paths,join(folder,rel));
      mkdirSync(dirname(path),{recursive:true});
      const hash = copySourceSync(item, from, path);
      if (digest(path)!==hash) throw Error('复制中原工程发生变化。');
      files.push({ rel, hash });
    }
    if (files.some(({rel,hash}) => digest(from(rel)) !== hash)) throw Error('复制中原工程发生变化。');
    if (!hasFilm) {
      const main = join(folder,'film.html');
      writeFileSync(main,'<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>',{flag:'wx'});
      files.push({rel:'film.html',hash:digest(main)});
    }
    const known = new Set(files.map(f => f.rel));
    const builtinTextRoot = join(OPENFILM_DIR, 'library', 'text', 'text', 'files');
    if (existsSync(builtinTextRoot)) {
      const seedBuiltinText = (srcDir, relPrefix) => {
        for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
          if (ent.isSymbolicLink() || ent.name.startsWith('.')) throw Error('内置文字组件含不支持的文件。');
          const srcPath = assertInsideWorkbench({ data: builtinTextRoot }, join(srcDir, ent.name));
          const targetRel = relPrefix + '/' + ent.name;
          if (ent.isDirectory()) {
            seedBuiltinText(srcPath, targetRel);
          } else if (ent.isFile()) {
            if (known.has(targetRel)) continue;
            const destPath = assertInsideWorkbench(paths, join(folder, targetRel));
            mkdirSync(dirname(destPath), { recursive: true });
            copyFileSync(srcPath, destPath, constants.COPYFILE_EXCL);
            files.push({ rel: targetRel, hash: digest(destPath) });
            known.add(targetRel);
          }
        }
      };
      seedBuiltinText(builtinTextRoot, 'saved/openfilm/text-text');
    }
    if (!known.has('transitions/white.html')) {
      const whitePath = assertInsideWorkbench(paths, join(folder, 'transitions', 'white.html'));
      mkdirSync(dirname(whitePath), { recursive: true });
      writeFileSync(whitePath, WHITE_PAGE, { flag: 'wx' });
      files.push({ rel: 'transitions/white.html', hash: digest(whitePath) });
      known.add('transitions/white.html');
    }
    finishCopy(paths, folder, name, files, inventory);
    return {paths,folder};
  } catch (error) {
    rmSync(assertInsideWorkbench({data:sessionRoot},paths.data),{recursive:true,force:true});
    throw error;
  }
}

function projectLinkError(rel) {
  return Error(`工程中的「${rel}」是符号链接或目录联接。请将其替换为普通文件或实际目录后重试。`);
}

function hiddenEntryError(rel, ent) {
  const kind = ent.isDirectory() ? '目录' : '文件';
  return Error(`工程含链接或隐藏素材。工程中的「${rel}」是以点号开头的隐藏${kind}。请确认工程是否需要它，确认无用后将其移出工程再重试。`);
}

function listProjectCopySource(source) {
  if (!isAbsolute(source)) throw Error('请选择工程文件夹。');
  source = resolve(source);
  if (isInside(source,sessionRoot) || isInside(sessionRoot,source)) throw Error('请选择独立原工程。');
  try {
    return scanProjectSource(source);
  } catch (error) {
    // Path checks can reject a linked parent before directory traversal starts.
    if (!error.linkPath) throw error;
    const rel = isInside(source, error.linkPath) ? relative(source, error.linkPath) : '';
    throw projectLinkError(rel.split(sep).join('/') || '.');
  }
}

function scanProjectSource(source) {
  const from = rel => assertInsideWorkbench({data:source},join(source,rel));
  // Check metadata before looking through it for project markers.
  for (const dir of ['', '.openfilm']) {
    if (!existsSync(from(dir))) continue;
    for (const ent of readdirSync(from(dir), { withFileTypes: true })) {
      const rel = dir ? dir + '/' + ent.name : ent.name;
      if (ent.isSymbolicLink()) throw projectLinkError(rel);
      if (!dir && ent.name === '.gitkeep' && ent.isFile()) continue;
      if (ent.name.startsWith('.') && rel !== '.openfilm') throw hiddenEntryError(rel, ent);
    }
  }
  const media = sourceMediaLinks(source);
  const linked = existsSync(from(MEDIA_LINKS));
  const hasFilm = existsSync(from('film.html'));
  if (!hasFilm && !linked && !existsSync(from('.openfilm/id'))) throw Error('请选择已保存的 OpenFilm 工程文件夹。');
  const list = hasFilm ? ['film.html'] : [];
  if (linked) list.push(MEDIA_LINKS);
  for (const rel of ['captions.vtt','.openfilm/subtitles.json','.openfilm/settings.json'])
    if (existsSync(from(rel))) list.push(rel);
  const notedExports = readNotedOpenfilmExports(source);
  const isExport = rel => isOpenfilmExportFile(source, basename(source), rel, notedExports);
  function collect(dir, allow, nested, auxiliary = false) {
    for (const ent of readdirSync(from(dir), {withFileTypes:true})) {
      const rel = dir + '/' + ent.name;
      if (ent.isSymbolicLink()) {
        if (!rel.startsWith('assets/')) throw projectLinkError(rel);
        media.symlink(rel);
        continue;
      }
      if (ent.name === '.gitkeep' && isEmptyAssetsGitkeep(source, rel, true)) continue;
      if (auxiliary && dir.startsWith('timelines/') && ent.name === '.openfilm' && ent.isDirectory()) continue;
      if (auxiliary && ent.name === '.gitkeep' && ent.isFile()) continue;
      if (ent.name.startsWith('.')) throw hiddenEntryError(rel, ent);
      if (nested && ent.isDirectory()) collect(rel, allow, true, auxiliary);
      else if (ent.isFile() && (allow.test(ent.name) || isEditableCodePath(rel))) {
        if (!auxiliary || !isExport(rel)) list.push(rel);
      } else if (!auxiliary) throw Error('工程中的「' + rel + '」是不支持的文件类型或目录。请转换为支持的格式或移出工程后重试。');
    }
  }
  for (const [dir, allow] of Object.entries(patterns)) {
    if (existsSync(from(dir))) collect(dir, allow, dir !== 'transitions');
  }
  for (const ent of readdirSync(source, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || Object.hasOwn(patterns, ent.name)) continue;
    if (ent.isDirectory()) collect(ent.name, AUXILIARY_FILE, true, true);
    else if (ent.isFile() && AUXILIARY_FILE.test(ent.name) && !list.includes(ent.name) && !isExport(ent.name)) list.push(ent.name);
  }
  const files = [];
  for (const rel of list) {
    const path = from(rel), stat = lstatSync(path, { bigint: true });
    if (!stat.isFile()) throw Error('工程中的「' + rel + '」不是普通文件，请恢复文件后重试。');
    if (rel.startsWith('assets/') && stat.nlink > 1n && media.hardlink(rel, path)) continue;
    files.push({ rel, stat, size: Number(stat.size) });
  }
  return { source, hasFilm, files, from, imported: media.entries };
}

function finishCopy(paths, folder, name, files, { from, files: sourceFiles, hasFilm, imported }) {
  for (const { rel, stat } of sourceFiles) {
    checkSource(rel, stat, lstatSync(from(rel), { bigint: true }));
    checkTarget(rel, stat, lstatSync(assertInsideWorkbench(paths, join(folder, rel)), { bigint: true }));
  }
  const entries = syncProjectMedia(folder, paths, { normalize: true, imported });
  if (!hasFilm && !entries.length && !files.some(file => file.rel.startsWith('assets/'))) {
    throw Error('请先在工程中导入本地素材。');
  }
  const links = files.find(file => file.rel === MEDIA_LINKS);
  if (links || imported.length) {
    const hash = digest(join(folder, MEDIA_LINKS));
    if (links) links.hash = hash;
    else files.push({ rel: MEDIA_LINKS, hash });
  }
  writeFileSync(join(paths.data,'inputs.json'),JSON.stringify({name,files,baseline:files}),{flag:'wx'});
}

function planBuiltinCopy(files) {
  const known = new Set(files.map(f => f.rel));
  const seeded = [];
  const builtinTextRoot = join(OPENFILM_DIR, 'library', 'text', 'text', 'files');
  if (existsSync(builtinTextRoot)) {
    const walk = (srcDir, relPrefix) => {
      for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
        if (ent.isSymbolicLink() || ent.name.startsWith('.')) throw Error('内置文字组件含不支持的文件。');
        const srcPath = assertInsideWorkbench({ data: builtinTextRoot }, join(srcDir, ent.name));
        const targetRel = relPrefix + '/' + ent.name;
        if (ent.isDirectory()) walk(srcPath, targetRel);
        else if (ent.isFile() && !known.has(targetRel)) {
          seeded.push({ rel: targetRel, srcPath });
          known.add(targetRel);
        }
      }
    };
    walk(builtinTextRoot, 'saved/openfilm/text-text');
  }
  const whiteNeeded = !known.has('transitions/white.html');
  return { seeded, whiteNeeded };
}

async function digestAsync(path, signal) {
  const handle = await open(path, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('副本内不能使用链接。');
    for (;;) {
      throwIfAborted(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) return hash.digest('hex');
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

async function registeredDesktopProjects() {
  const desktop = await desktopStudio();
  if (!desktop) return [];
  const { projects } = await studioApi(desktop, '/api/projects?all=1', { method: 'GET' });
  if (!Array.isArray(projects)) throw Error('无法核对 OpenFilm 桌面版当前工程。');
  return projects.filter(project => typeof project.path === 'string' && !project.missing).map(project => project.path);
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error('已取消工程复制。');
  error.name = 'AbortError';
  throw error;
}

// Async variant of prepareProjectCopy with identical validation and security checks.
export async function prepareProjectCopyAsync(source, { onProgress, signal } = {}) {
  if (onProgress !== undefined && typeof onProgress !== 'function') throw Error('进度回调必须是函数。');
  throwIfAborted(signal);
  const inventory = listProjectCopySource(source);
  const { source: resolvedSource, hasFilm, files: sourceFiles, from } = inventory;
  const plan = planBuiltinCopy(sourceFiles);
  const files = [];
  const total = sourceFiles.length + (hasFilm ? 0 : 1) + plan.seeded.length + (plan.whiteNeeded ? 1 : 0);
  const totalBytes = sourceFiles.reduce((sum, file) => sum + file.size, 0);
  let copiedBytes = 0;
  let done = 0;
  const report = (current) => onProgress?.({ done, total, current, copiedBytes, totalBytes });
  report(null);
  assertInsideWorkbench({data:WORKBENCH_ROOT},sessionRoot);
  mkdirSync(sessionRoot,{recursive:true});
  const paths = dataPaths(mkdtempSync(join(sessionRoot,'review-')));
  const name = basename(resolvedSource);
  const folder = join(paths.library,name);
  try {
    for (const {rel,stat} of sourceFiles) {
      throwIfAborted(signal);
      const path = assertInsideWorkbench(paths,join(folder,rel));
      mkdirSync(dirname(path),{recursive:true});
      const sourceHandle = await open(from(rel), 'r');
      let targetHandle;
      const hash = createHash('sha256');
      let fileBytes = 0;
      try {
        const before = await sourceHandle.stat({ bigint: true });
        checkSource(rel, stat, before);
        targetHandle = await open(path, 'wx');
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        for (;;) {
          throwIfAborted(signal);
          const { bytesRead } = await sourceHandle.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          let written = 0;
          while (written < bytesRead) {
            const result = await targetHandle.write(chunk, written, bytesRead - written, null);
            if (!result.bytesWritten) throw Error('工程副本写入失败。');
            written += result.bytesWritten;
          }
          fileBytes += bytesRead;
          copiedBytes += bytesRead;
          report(rel);
        }
        const after = await sourceHandle.stat({ bigint: true });
        const targetStat = await targetHandle.stat({ bigint: true });
        checkSource(rel, before, after);
        checkTarget(rel, before, targetStat);
        if (fileBytes !== Number(before.size)) throw Error('复制中原工程发生变化。');
      } finally {
        try { await targetHandle?.close(); } finally { await sourceHandle.close(); }
      }
      files.push({rel,hash:hash.digest('hex')});
      done++;
      report(rel);
    }
    if (!hasFilm) {
      throwIfAborted(signal);
      const main = join(folder,'film.html');
      writeFileSync(main,'<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>',{flag:'wx'});
      files.push({rel:'film.html',hash:digest(main)});
      done++;
      report('film.html');
    }
    for (const item of plan.seeded) {
      throwIfAborted(signal);
      const destPath = assertInsideWorkbench(paths, join(folder, item.rel));
      mkdirSync(dirname(destPath), { recursive: true });
      await copyFile(item.srcPath, destPath, constants.COPYFILE_EXCL);
      files.push({ rel: item.rel, hash: await digestAsync(destPath, signal) });
      done++;
      report(item.rel);
    }
    if (plan.whiteNeeded) {
      throwIfAborted(signal);
      const whitePath = assertInsideWorkbench(paths, join(folder, 'transitions', 'white.html'));
      mkdirSync(dirname(whitePath), { recursive: true });
      writeFileSync(whitePath, WHITE_PAGE, { flag: 'wx' });
      files.push({ rel: 'transitions/white.html', hash: digest(whitePath) });
      done++;
      report('transitions/white.html');
    }
    throwIfAborted(signal);
    finishCopy(paths, folder, name, files, inventory);
    return {paths,folder};
  } catch (error) {
    rmSync(assertInsideWorkbench({data:sessionRoot},paths.data),{recursive:true,force:true});
    throw error;
  }
}

const REVIEW_COPY_ID = /^review-[a-zA-Z0-9_-]{6}$/;
export const DEFAULT_COPY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function processStartedAt(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === 'win32') {
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
        { encoding: 'utf8', windowsHide: true, timeout: 2500 }).trim();
      const timestamp = Date.parse(output);
      return Number.isFinite(timestamp) ? timestamp : null;
    }
    const output = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2500 }).trim();
    const timestamp = Date.parse(output);
    return Number.isFinite(timestamp) ? timestamp : null;
  } catch {
    return null;
  }
}

export function isAssistantOwnerLive(owner, { modifiedAt, processStartedAtFn = processStartedAt, alive = pidAlive } = {}) {
  if (!Number.isInteger(owner?.pid) || !alive(owner.pid)) return false;
  const recordedStartedAt = Number.isFinite(owner.startedAt) ? owner.startedAt : modifiedAt;
  const currentStartedAt = processStartedAtFn(owner.pid);
  if (!Number.isFinite(recordedStartedAt) || !Number.isFinite(currentStartedAt)) return true;
  return recordedStartedAt + 2000 >= currentStartedAt;
}

function hasLiveAssistantOwner(copyDir) {
  const ownerFile = join(copyDir, 'assistant-owner.json');
  const stat = lstatSync(ownerFile, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.isSymbolicLink()) return true;
  try {
    const raw = JSON.parse(readFileSync(ownerFile, 'utf8'));
    return isAssistantOwnerLive(raw, { modifiedAt: stat.mtimeMs });
  } catch {
    return false;
  }
}

function treeInfo(dir) {
  let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const ent of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, ent.name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) return { bytes: 0, link: true };
      if (stat.isDirectory()) stack.push(path);
      else if (stat.isFile()) bytes += Number(stat.size);
    }
  }
  return { bytes, link: false };
}

// Remove old, inactive review copies while protecting every live/remembered/current copy.
export async function cleanupProjectCopies(options = {}) {
  const {
    currentId = null,
    keepIds = [],
    onlyIds = null,
    minAgeMs = DEFAULT_COPY_MAX_AGE_MS,
    rememberedId: rememberedOverride,
  } = options ?? {};
  if (currentId !== null && currentId !== undefined && !REVIEW_COPY_ID.test(currentId)) throw Error('无效的本机副本。');
  if (!Array.isArray(keepIds) || keepIds.some(id => typeof id !== 'string' || !REVIEW_COPY_ID.test(id))) throw Error('无效的本机副本。');
  if (onlyIds !== null && onlyIds !== undefined && (!Array.isArray(onlyIds) || onlyIds.some(id => typeof id !== 'string' || !REVIEW_COPY_ID.test(id)))) throw Error('无效的本机副本。');
  if (typeof minAgeMs !== 'number' || !Number.isFinite(minAgeMs) || minAgeMs < 0) throw Error('无效的副本保留时间。');
  const report = { scanned: 0, deletedIds: [], deleted: [], freedBytes: 0, kept: [], errors: [] };
  assertInsideWorkbench({ data: WORKBENCH_ROOT }, sessionRoot);
  if (!existsSync(sessionRoot)) return report;
  const rootStat = lstatSync(sessionRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw Error('副本目录异常，已拒绝清理。');
  let rememberedId = rememberedOverride;
  if (rememberedId === undefined) {
    try {
      const { lastProject } = await import('./project-grant.mjs');
      rememberedId = lastProject()?.id ?? null;
    } catch {
      rememberedId = null;
    }
  }
  if (rememberedId !== null && rememberedId !== undefined && !REVIEW_COPY_ID.test(rememberedId)) rememberedId = null;
  const onlySet = onlyIds ? new Set(onlyIds) : null;
  const keepSet = new Set(keepIds);
  const now = Date.now();
  let desktopProjects;
  for (const ent of readdirSync(sessionRoot, { withFileTypes: true })) {
    const id = ent.name;
    if (!REVIEW_COPY_ID.test(id)) continue;
    const copyDir = join(sessionRoot, id);
    const stat = lstatSync(copyDir, { throwIfNoEntry: false });
    if (!stat) continue;
    report.scanned++;
    const keep = (reason) => { report.kept.push({ id, reason }); };
    if (stat.isSymbolicLink()) { keep('symlink'); continue; }
    if (!stat.isDirectory()) { keep('not-directory'); continue; }
    if (onlySet && !onlySet.has(id)) { keep('not-selected'); continue; }
    if (id === currentId) { keep('current'); continue; }
    if (keepSet.has(id)) { keep('keep'); continue; }
    if (id === rememberedId) { keep('remembered'); continue; }
    try {
      if (hasLiveAssistantOwner(copyDir)) { keep('live-owner'); continue; }
    } catch {
      keep('owner-check-failed'); continue;
    }
    const ageMs = now - Number(stat.mtimeMs);
    if (minAgeMs > 0 && ageMs < minAgeMs) { keep('too-new'); continue; }
    try {
      const studio = await inspectStudio(dataPaths(copyDir));
      if (studio.running || studio.alive.length) { keep('running-studio'); continue; }
      if (!desktopProjects) {
        desktopProjects = registeredDesktopProjects().catch((error) => {
          desktopProjects = undefined;
          throw error;
        });
      }
      if ((await desktopProjects).some(path => isInside(copyDir, path))) { keep('desktop-project'); continue; }
    } catch {
      keep('studio-check-failed'); continue;
    }
    try {
      const safeDir = assertInsideWorkbench({ data: sessionRoot }, copyDir);
      if (dirname(safeDir) !== resolve(sessionRoot) || basename(safeDir) !== id) { keep('unsafe-path'); continue; }
      const tree = treeInfo(safeDir);
      if (tree.link) { keep('symlink'); continue; }
      if (hasLiveAssistantOwner(safeDir)) { keep('live-owner'); continue; }
      rmSync(safeDir, { recursive: true, force: true });
      report.deletedIds.push(id);
      report.deleted.push({ id, bytes: tree.bytes });
      report.freedBytes += tree.bytes;
    } catch (error) {
      report.errors.push({ id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return report;
}

export function projectCopyInfo(id) {
  if (!/^review-[a-zA-Z0-9_-]{6}$/.test(id)) throw Error('无效的本机副本。');
  const paths = dataPaths(assertInsideWorkbench({data:sessionRoot},join(sessionRoot,id)));
  const manifest=assertInsideWorkbench(paths,join(paths.data,'inputs.json'));
  const raw = JSON.parse(readFileSync(manifest,'utf8'));
  const {name,files} = raw;
  const baseline = Array.isArray(raw.baseline) ? raw.baseline : files;
  if (!name || basename(name)!==name || name==='.' || name==='..') throw Error('无效的工程名。');
  const folder = assertInsideWorkbench(paths,join(paths.library,name));
  return {paths,folder,name,files,baseline,manifest};
}

export async function bindProjectSession(id, options = {}) {
  const {
    desktop = false,
    acceptDesktop = false,
    launchDesktop = true,
    fallbackToIsolated = false,
    findDesktop = desktopStudio,
    openStudio = openInStudio,
  } = options;
  const {paths,folder,name,files,baseline,manifest}=projectCopyInfo(id);
  const pinnedBaseline = baseline.map((f) => ({ rel: f.rel, hash: f.hash }));
  const scoped = {data:folder};
  const inputs=new Set(files.map(f=>f.rel));
  // Hash at binding time, then invalidate on replacement or any metadata change.
  // Re-reading every video twice per tool call can exceed the gateway deadline.
  const verified = new Map();
  function reloadInputs() {
    const fresh = projectCopyInfo(id);
    files.length = 0;
    for (const { rel, hash } of fresh.files) files.push({ rel, hash });
    inputs.clear();
    for (const f of files) inputs.add(f.rel);
    verified.clear();
    return files.length;
  }

  function verifyInputs() {
    if (existsSync(join(folder, MEDIA_LINKS)) !== inputs.has(MEDIA_LINKS)) throw Error('副本素材清单发生变化，请重新核对。');
    for (const {rel,hash} of files) {
      const file=assertInsideWorkbench(scoped,join(folder,rel));
      const stat = lstatSync(file,{bigint:true});
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('副本文件类型发生变化。');
      const stamp = [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
      if (verified.get(rel) !== stamp) {
        if (digest(file) !== hash) throw Error('副本内容发生变化，请重新核对。');
        verified.set(rel,stamp);
      }
    }
    syncProjectMedia(folder, paths);
    const notedExports = readNotedOpenfilmExports(folder);
    for (const item of readdirSync(folder,{recursive:true,withFileTypes:true})) {
      const rel=relative(folder,join(item.parentPath,item.name)).split(sep).join('/');
      if (item.isSymbolicLink()) throw Error('副本包含未选中的额外文件。');
      if (item.isFile() && !rel.startsWith('.openfilm/') && !inputs.has(rel)
          && !isEmptyAssetsGitkeep(folder, rel) && !isOpenfilmExportFile(folder, name, rel, notedExports))
        throw Error('副本包含未选中的额外文件。');
    }
  }
  function planMissingBuiltins() {
    const known = new Set(files.map((f) => f.rel));
    const missing = [];
    const builtinTextRoot = join(OPENFILM_DIR, 'library', 'text', 'text', 'files');
    if (existsSync(builtinTextRoot)) {
      const walk = (srcDir, relPrefix) => {
        for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
          if (ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
          const srcPath = assertInsideWorkbench({ data: builtinTextRoot }, join(srcDir, ent.name));
          const targetRel = relPrefix + '/' + ent.name;
          if (ent.isDirectory()) {
            walk(srcPath, targetRel);
          } else if (ent.isFile() && !known.has(targetRel)) {
            missing.push({ rel: targetRel, srcPath });
            known.add(targetRel);
          }
        }
      };
      walk(builtinTextRoot, 'saved/openfilm/text-text');
    }
    if (!known.has('transitions/white.html')) {
      missing.push({ rel: 'transitions/white.html', content: WHITE_PAGE });
      known.add('transitions/white.html');
    }
    return missing;
  }
  function acceptDesktopChanges() {
    const diskEditable = new Set(DESKTOP_EDITABLE);
    for (const f of files) {
      if (isEditableCodePath(f.rel)) diskEditable.add(f.rel);
    }
    const notedExports = readNotedOpenfilmExports(folder);
    for (const item of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      const rel = relative(folder, join(item.parentPath, item.name)).split(sep).join('/');
      if (item.isSymbolicLink()) throw Error('副本包含未选中的额外文件。');
      if (item.isFile() && !rel.startsWith('.openfilm/') && !isEmptyAssetsGitkeep(folder, rel)) {
        if (isEditableCodePath(rel)) {
          diskEditable.add(rel);
        } else if (!inputs.has(rel) && !DESKTOP_EDITABLE.has(rel) && !isOpenfilmExportFile(folder, name, rel, notedExports)) {
          throw Error('副本包含未选中的额外文件「' + rel + '」，请移出副本后重试。');
        }
      }
    }
    for (const { rel, hash } of files) {
      if (isMutableCopyFile(rel)) continue;
      const file = assertInsideWorkbench(scoped, join(folder, rel));
      const stat = lstatSync(file, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('副本文件类型发生变化。');
      const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
      if (verified.get(rel) !== stamp) {
        if (digest(file) !== hash) throw Error('副本内容发生变化，请重新核对。');
        verified.set(rel, stamp);
      }
    }
    syncProjectMedia(folder, paths, { normalize: true });
    let dirty = false;
    const editableHashes = new Map();
    const invalidated = [];
    for (const rel of diskEditable) {
      const full = assertInsideWorkbench(scoped, join(folder, rel));
      const existing = files.find((f) => f.rel === rel);
      const stat = lstatSync(full, { bigint: true, throwIfNoEntry: false });
      if (!stat) {
        if (rel === 'film.html') throw Error('副本文件类型发生变化。');
        if (existing) {
          dirty = true;
          invalidated.push(rel);
        }
        continue;
      }
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('副本文件类型发生变化。');
      const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
      const hash = existing && verified.get(rel) === stamp ? existing.hash : digest(full);
      if (!existing || existing.hash !== hash) {
        dirty = true;
        invalidated.push(rel);
      }
      editableHashes.set(rel, hash);
    }
    const missingBuiltins = planMissingBuiltins();
    if (!dirty && !missingBuiltins.length) {
      verifyInputs();
      return { changed: false };
    }
    const previousFiles = files.map((f) => ({ ...f }));
    const temp = manifest + '.' + randomUUID();
    const writtenBuiltins = [];
    try {
      const newlySeeded = [];
      for (const item of missingBuiltins) {
        const destPath = assertInsideWorkbench(scoped, join(folder, item.rel));
        mkdirSync(dirname(destPath), { recursive: true });
        if (item.srcPath) {
          copyFileSync(item.srcPath, destPath, constants.COPYFILE_EXCL);
        } else {
          writeFileSync(destPath, item.content, { flag: 'wx' });
        }
        writtenBuiltins.push(destPath);
        newlySeeded.push({ rel: item.rel, hash: digest(destPath) });
      }
      const ordered = [];
      for (const entry of files) {
        if (!isMutableCopyFile(entry.rel)) {
          ordered.push({ rel: entry.rel, hash: entry.hash });
        } else if (editableHashes.has(entry.rel)) {
          ordered.push({ rel: entry.rel, hash: editableHashes.get(entry.rel) });
          editableHashes.delete(entry.rel);
        }
      }
      for (const seeded of newlySeeded) ordered.push(seeded);
      for (const [rel, hash] of editableHashes) ordered.push({ rel, hash });
      files.length = 0;
      files.push(...ordered);
      inputs.clear();
      for (const f of files) inputs.add(f.rel);
      for (const rel of invalidated) verified.delete(rel);
      verifyInputs();
      writeFileSync(temp, JSON.stringify({ name, files, baseline: pinnedBaseline }), { flag: 'wx' });
      renameSync(temp, manifest);
      return { changed: true };
    } catch (error) {
      for (const p of writtenBuiltins) rmSync(p, { force: true });
      files.length = 0;
      files.push(...previousFiles);
      inputs.clear();
      for (const f of files) inputs.add(f.rel);
      for (const rel of invalidated) verified.delete(rel);
      rmSync(temp, { force: true });
      throw error;
    }
  }

  function assertSafeCodePathChain(rel) {
    if (!isEditableCodePath(rel)) throw Error('不支持的代码文件路径。');
    const parts = rel.split('/');
    let cur = folder;
    for (let i = 0; i < parts.length - 1; i++) {
      cur = assertInsideWorkbench(scoped, join(cur, parts[i]));
      const st = lstatSync(cur, { throwIfNoEntry: false });
      if (st && (st.isSymbolicLink() || !st.isDirectory())) throw Error('代码目录包含链接或非法节点。');
    }
    return assertInsideWorkbench(scoped, join(folder, rel));
  }

  function pruneEmptyCodeDirs(rel) {
    const parts = rel.split('/');
    for (let depth = parts.length - 1; depth >= 1; depth--) {
      const dir = assertInsideWorkbench(scoped, join(folder, ...parts.slice(0, depth)));
      try {
        if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: false });
        else break;
      } catch {
        break;
      }
    }
  }

  function writeOrDeleteCodeFile(rel, bytesOrNull) {
    const full = assertSafeCodePathChain(rel);
    if (bytesOrNull === null) {
      rmSync(full, { force: true });
      pruneEmptyCodeDirs(rel);
      return null;
    }
    mkdirSync(dirname(full), { recursive: true });
    // Matches OpenFilm watch.mjs WRITING regex (/\.([0-9a-f-]{8,})\.tmp$/) so Studio fires one settled `files` event
    const tmp = `${full}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, bytesOrNull, { flag: 'wx' });
      renameSync(tmp, full);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    return digest(full);
  }

  function applyCodeWrites(pageWrites = []) {
    if (!Array.isArray(pageWrites) || !pageWrites.length) {
      return { snapshots: [], afterHashes: new Map() };
    }
    /** @type {{ path: string, prevBytes: Buffer | null, prevHash: string | null }[]} */
    const snapshots = [];
    for (const item of pageWrites) {
      const full = assertSafeCodePathChain(item.path);
      const st = lstatSync(full, { bigint: true, throwIfNoEntry: false });
      if (st) {
        if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1n) throw Error('副本文件类型发生变化。');
        const prevBytes = readFileSync(full);
        snapshots.push({
          path: item.path,
          prevBytes,
          prevHash: createHash('sha256').update(prevBytes).digest('hex'),
        });
      } else {
        snapshots.push({ path: item.path, prevBytes: null, prevHash: null });
      }
    }
    const afterHashes = new Map();
    const written = [];
    try {
      for (let i = 0; i < pageWrites.length; i++) {
        const { path, content } = pageWrites[i];
        const bytes = content === null ? null : Buffer.from(content, 'utf8');
        const newHash = writeOrDeleteCodeFile(path, bytes);
        afterHashes.set(path, newHash);
        written.push(snapshots[i]);
      }
      acceptDesktopChanges();
      return { snapshots, afterHashes };
    } catch (err) {
      for (let i = written.length - 1; i >= 0; i--) {
        try { writeOrDeleteCodeFile(written[i].path, written[i].prevBytes); } catch { /* best-effort rollback */ }
      }
      try { acceptDesktopChanges(); } catch { /* ignore */ }
      throw err;
    }
  }

  function verifyCodeHashes(snapshots = [], expectedAfterHashes = null) {
    if (!Array.isArray(snapshots) || !snapshots.length || !(expectedAfterHashes instanceof Map)) return;
    for (const snap of snapshots) {
      const full = assertSafeCodePathChain(snap.path);
      const expected = expectedAfterHashes.get(snap.path) ?? null;
      const st = lstatSync(full, { bigint: true, throwIfNoEntry: false });
      const actual = st && st.isFile() && !st.isSymbolicLink() ? digest(full) : null;
      if (actual !== expected) {
        throw Error('应用 AI 方案后代码页面已被手动修改，为避免覆盖你的手改，请在 OpenFilm 桌面版「版本历史」中恢复。');
      }
    }
  }

  function restoreCodeWrites(snapshots = [], expectedAfterHashes = null) {
    if (!Array.isArray(snapshots) || !snapshots.length) return;
    verifyCodeHashes(snapshots, expectedAfterHashes);
    for (let i = snapshots.length - 1; i >= 0; i--) {
      writeOrDeleteCodeFile(snapshots[i].path, snapshots[i].prevBytes);
    }
    acceptDesktopChanges();
  }

  const SAFE_LIB_ASSET_RE = /^assets\/(?:library\/)?(?:community-(?:sound|music)-|library-)[A-Za-z0-9._-]+\.(?:mp3|m4a|wav|ogg|flac|aac)$/i;

  function pruneEmptyLibraryDir() {
    const libDir = assertInsideWorkbench(scoped, join(folder, 'assets', 'library'));
    try {
      if (existsSync(libDir) && readdirSync(libDir).length === 0) rmSync(libDir, { recursive: false });
    } catch { /* ignore */ }
  }

  async function applyLibraryImports(imports = [], fetchItemFile) {
    if (!Array.isArray(imports) || !imports.length) return { addedRels: [] };
    if (typeof fetchItemFile !== 'function') throw Error('当前环境未启用内置音效与配乐导入器。');
    for (const seg of [['assets'], ['assets', 'library']]) {
      const dir = assertInsideWorkbench(scoped, join(folder, ...seg));
      const st = lstatSync(dir, { throwIfNoEntry: false });
      if (st && (st.isSymbolicLink() || !st.isDirectory())) throw Error('素材目录包含链接或非法节点。');
    }
    const newlyAdded = [];
    const writtenPaths = [];
    const previousFiles = files.map((f) => ({ ...f }));
    const temp = manifest + '.' + randomUUID();
    try {
      for (const entry of imports) {
        const rel = entry?.destPath;
        if (typeof rel !== 'string' || !SAFE_LIB_ASSET_RE.test(rel)) throw Error('不支持的内置音频目标路径。');
        const destFull = assertInsideWorkbench(scoped, join(folder, rel));
        if (inputs.has(rel) && existsSync(destFull)) continue;
        const srcFull = await fetchItemFile(entry.itemId);
        if (!srcFull || !existsSync(srcFull)) {
          throw Error('无法获取所选 OpenFilm 内置音效或配乐文件，请确认本机网络连接正常后重试。');
        }
        mkdirSync(dirname(destFull), { recursive: true });
        const tmpFile = `${destFull}.${randomUUID()}.tmp`;
        try {
          copyFileSync(srcFull, tmpFile, constants.COPYFILE_EXCL);
          renameSync(tmpFile, destFull);
        } catch (err) {
          rmSync(tmpFile, { force: true });
          throw err;
        }
        writtenPaths.push(destFull);
        newlyAdded.push({ rel, hash: digest(destFull) });
      }
      if (!newlyAdded.length) return { addedRels: [] };
      files.push(...newlyAdded);
      for (const item of newlyAdded) inputs.add(item.rel);
      verifyInputs();
      writeFileSync(temp, JSON.stringify({ name, files, baseline: pinnedBaseline }), { flag: 'wx' });
      renameSync(temp, manifest);
      return { addedRels: newlyAdded.map((x) => x.rel) };
    } catch (error) {
      for (const p of writtenPaths) rmSync(p, { force: true });
      pruneEmptyLibraryDir();
      files.length = 0;
      files.push(...previousFiles);
      inputs.clear();
      for (const f of files) inputs.add(f.rel);
      rmSync(temp, { force: true });
      throw error;
    }
  }

  function restoreLibraryImports(addedRels = []) {
    if (!Array.isArray(addedRels) || !addedRels.length) return;
    const removeSet = new Set(addedRels.filter((r) => typeof r === 'string' && SAFE_LIB_ASSET_RE.test(r)));
    if (!removeSet.size) return;
    const previousFiles = files.map((f) => ({ ...f }));
    const temp = manifest + '.' + randomUUID();
    try {
      for (const rel of removeSet) {
        const full = assertInsideWorkbench(scoped, join(folder, rel));
        rmSync(full, { force: true });
        verified.delete(rel);
      }
      pruneEmptyLibraryDir();
      const remaining = files.filter((f) => !removeSet.has(f.rel));
      files.length = 0;
      files.push(...remaining);
      inputs.clear();
      for (const f of files) inputs.add(f.rel);
      verifyInputs();
      writeFileSync(temp, JSON.stringify({ name, files, baseline: pinnedBaseline }), { flag: 'wx' });
      renameSync(temp, manifest);
    } catch (error) {
      files.length = 0;
      files.push(...previousFiles);
      inputs.clear();
      for (const f of files) inputs.add(f.rel);
      rmSync(temp, { force: true });
      throw error;
    }
  }
  let projectId;
  let editorUrl = null;
  let desktopMode = false;
  if (desktop) {
    acceptDesktopChanges();
    const desk = await findDesktop({ launch: launchDesktop });
    if (desk) {
      const opened = await openStudio(desk, { path: folder, now: false });
      const project = opened?.project;
      if (!project || typeof project.id !== 'string' || !/^[\w-]{6,80}$/.test(project.id)
          || typeof project.path !== 'string' || resolve(project.path) !== resolve(folder)) {
        throw Error('未能确认桌面版打开的是当前独立副本。');
      }
      const idDir = assertInsideWorkbench(scoped, join(folder, '.openfilm'));
      const idFile = assertInsideWorkbench(scoped, join(idDir, 'id'));
      if (existsSync(idFile)) {
        if (readFileSync(idFile, 'utf8').trim() !== project.id) throw Error('副本工程身份不匹配。');
      } else {
        mkdirSync(idDir, { recursive: true });
        writeFileSync(idFile, project.id, { flag: 'wx' });
      }
      projectId = project.id;
      desktopMode = true;
    } else if (fallbackToIsolated) {
      const { run, running } = await inspectStudio(paths);
      if (!running) throw Error('请先启动本次副本的独立工作台。');
      const { project } = await openStudio(run, { path: folder, now: false });
      projectId = project.id;
      editorUrl = run.origin + '/open?key=' + encodeURIComponent(run.key) + '&to=' + encodeURIComponent('/projects/' + project.id);
    } else {
      throw Error('未能连接本机 OpenFilm 桌面版。');
    }
  } else {
    if (acceptDesktop) acceptDesktopChanges();
    else verifyInputs();
    const { run, running } = await inspectStudio(paths);
    if (!running) throw Error('请先启动本次副本的独立工作台。');
    const { project } = await openStudio(run, { path: folder, now: false });
    projectId = project.id;
    editorUrl = run.origin + '/open?key=' + encodeURIComponent(run.key) + '&to=' + encodeURIComponent('/projects/' + project.id);
  }
  // Only the paired editor's successful, non-rebased write can advance the
  // timeline. Every other file must still match the original inventory.
  function acceptTimeline(rev) {
    const main = files.find(f=>f.rel==='film.html');
    const hash = digest(assertInsideWorkbench(scoped,join(folder,'film.html')));
    if (!main || hash.slice(0,16)!==rev) throw Error('应用后的时间线与编辑器回执不符。');
    const previous=main.hash;
    const temp=manifest+'.'+randomUUID();
    try {
      main.hash=hash;
      verified.delete(main.rel);
      verifyInputs();
      writeFileSync(temp,JSON.stringify({name,files,baseline:pinnedBaseline}),{flag:'wx'});
      renameSync(temp,manifest);
    } catch (error) {
      main.hash=previous;
      verified.delete(main.rel);
      rmSync(temp,{force:true});
      throw error;
    }
  }
  const session=Object.freeze({
    folder,projectId,paths:Object.freeze(paths),editorUrl,desktopMode,
    reloadInputs,verifyInputs,acceptTimeline,acceptDesktopChanges,applyCodeWrites,verifyCodeHashes,restoreCodeWrites,
    applyLibraryImports,restoreLibraryImports,
  });
  sessions.add(session);
  return session;
}
