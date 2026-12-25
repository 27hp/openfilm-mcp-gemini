import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  constants, copyFileSync, existsSync, lstatSync, mkdirSync,
  readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { assertInsideWorkbench, dataPaths, runtimes, WORKBENCH_ROOT } from './config.mjs';
import { desktopStudio } from './desktop-target.mjs';
import { createBoundProjectReader } from './mcp-project.mjs';
import { inspectStudio, openInStudio } from './studio.mjs';
import { isEditableCodePath } from '../plugin/web-ai-bridge/core/capabilities.mjs';

const runFile = promisify(execFile);
const SAFE_LIB_ASSET_RE = /^assets\/(?:library\/)?(?:community-(?:sound|music)-|library-)[A-Za-z0-9._-]+\.(?:mp3|m4a|wav|ogg|flac|aac)$/i;
const inPlaceSessions = new WeakSet();
export const isInPlaceSession = (fixture) => inPlaceSessions.has(fixture);

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

export async function bindInPlaceSession(folder, {
  projectId: expectedId,
  paths = dataPaths(),
  autoApply = true,
  lazyDesktop = false,
  findDesktop = desktopStudio,
  openStudio = openInStudio,
  inspect = inspectStudio,
} = {}) {
  const root = assertInsideWorkbench({ data: resolve(folder) }, resolve(folder), 'Project');
  const rootStat = lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw Error('工程目录不存在或不是有效的普通文件夹。');
  }
  const scoped = { data: root };
  const idDir = assertInsideWorkbench(scoped, join(root, '.openfilm'));
  const idFile = assertInsideWorkbench(scoped, join(idDir, 'id'));

  function verifyOrWriteProjectId(openedProject) {
    if (!openedProject || typeof openedProject.id !== 'string' || !/^[\w-]{6,80}$/.test(openedProject.id)
        || typeof openedProject.path !== 'string' || resolve(openedProject.path) !== root) {
      throw Error('未能确认 OpenFilm 打开的是当前原地工程。');
    }
    if (existsSync(idFile)) {
      const existing = readFileSync(idFile, 'utf8').trim();
      if (existing !== openedProject.id) throw Error('工程身份不匹配。');
    } else {
      mkdirSync(idDir, { recursive: true });
      writeFileSync(idFile, openedProject.id, { flag: 'wx' });
    }
    if (expectedId && expectedId !== openedProject.id) {
      throw Error('工程身份不匹配。');
    }
    return openedProject.id;
  }

  let projectId = null;
  let editorUrl = null;
  let desktopMode = false;
  let studioOwner = null;
  let startedStudio = false;

  if (autoApply) {
    const desk = await findDesktop({ launch: false });
    if (desk) {
      const opened = await openStudio(desk, { path: root, now: false });
      projectId = verifyOrWriteProjectId(opened?.project);
      desktopMode = true;
      studioOwner = desk;
    } else if (lazyDesktop && process.env.OPENFILM_DESKTOP_HOME !== 'none' && existsSync(idFile)) {
      const idStat = lstatSync(idFile, { throwIfNoEntry: false });
      if (idStat && idStat.isFile() && !idStat.isSymbolicLink()) {
        const existing = readFileSync(idFile, 'utf8').trim();
        if (/^[\w-]{6,80}$/.test(existing) && (!expectedId || expectedId === existing)) {
          projectId = existing;
          desktopMode = true;
        }
      }
    }
    if (!desktopMode) {
      const launched = await findDesktop({ launch: true });
      if (launched) {
        const opened = await openStudio(launched, { path: root, now: false });
        projectId = verifyOrWriteProjectId(opened?.project);
        desktopMode = true;
        studioOwner = launched;
      }
    }
  }

  if (!desktopMode) {
    let st = await inspect(paths);
    if (!st.running) {
      await runFile(
        runtimes().node ?? process.execPath,
        [join(WORKBENCH_ROOT, 'src/launcher.mjs'), 'start', '--no-open'],
        { env: { ...process.env, OPENFILM_WORKBENCH_DATA: paths.data }, windowsHide: true, timeout: 60000 },
      );
      startedStudio = true;
      st = await inspect(paths);
      if (!st.running) throw Error('共享工作台 Studio 启动失败。');
    }
    const opened = await openStudio(st.run, { path: root, now: false });
    projectId = verifyOrWriteProjectId(opened?.project);
    studioOwner = st.run;
    editorUrl = st.run.origin + '/open?key=' + encodeURIComponent(st.run.key) + '&to=' + encodeURIComponent('/projects/' + projectId);
  }

  const boundReader = await createBoundProjectReader(root, projectId);
  const readProject = async (options) => {
    assertInsideWorkbench(scoped, idFile, 'MCP 工程 ID');
    if (readFileSync(idFile, 'utf8').trim() !== projectId) {
      throw new Error('工程身份已变化，请重新绑定。');
    }
    const result = await boundReader(options);
    result.input.projectFolder = root;
    return result;
  };

  function assertSafeCodePathChain(rel) {
    if (!isEditableCodePath(rel)) throw Error('不支持的代码文件路径。');
    const parts = rel.split('/');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      cur = join(cur, parts[i]);
      const st = lstatSync(cur, { throwIfNoEntry: false });
      if (!st) break;
      if (st.isSymbolicLink()) throw Error('工程目录包含符号链接，已拒绝写入。');
      if (i < parts.length - 1 && !st.isDirectory()) throw Error('代码文件路径父节点不是目录。');
    }
    return assertInsideWorkbench(scoped, join(root, rel));
  }

  function pruneEmptyCodeDirs(rel) {
    let dir = dirname(join(root, rel));
    while (dir.length > root.length && resolve(dir) !== root) {
      try {
        if (readdirSync(dir).length === 0) rmSync(dir, { recursive: false });
        else break;
      } catch {
        break;
      }
      dir = dirname(dir);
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
    // Atomic write-and-rename preserves any external hardlinks to the previous inode
    // and matches OpenFilm watch.mjs WRITING regex (/\.([0-9a-f-]{8,})\.tmp$/).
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
    const snapshots = [];
    for (const item of pageWrites) {
      const full = assertSafeCodePathChain(item?.path);
      const st = lstatSync(full, { bigint: true, throwIfNoEntry: false });
      if (st) {
        if (st.isSymbolicLink() || !st.isFile()) throw Error('工程代码文件类型异常。');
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
      return { snapshots, afterHashes };
    } catch (err) {
      for (let i = written.length - 1; i >= 0; i--) {
        try { writeOrDeleteCodeFile(written[i].path, written[i].prevBytes); } catch { /* best-effort rollback */ }
      }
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
    if (expectedAfterHashes) verifyCodeHashes(snapshots, expectedAfterHashes);
    for (let i = snapshots.length - 1; i >= 0; i--) {
      writeOrDeleteCodeFile(snapshots[i].path, snapshots[i].prevBytes);
    }
  }

  function pruneEmptyLibraryDir() {
    const libDir = assertInsideWorkbench(scoped, join(root, 'assets', 'library'));
    try {
      if (existsSync(libDir) && readdirSync(libDir).length === 0) rmSync(libDir, { recursive: false });
    } catch { /* ignore */ }
  }

  async function applyLibraryImports(imports = [], fetchItemFile) {
    if (!Array.isArray(imports) || !imports.length) return { addedRels: [] };
    if (typeof fetchItemFile !== 'function') throw Error('当前环境未启用内置音效与配乐导入器。');
    for (const seg of [['assets'], ['assets', 'library']]) {
      const dir = assertInsideWorkbench(scoped, join(root, ...seg));
      const st = lstatSync(dir, { throwIfNoEntry: false });
      if (st && (st.isSymbolicLink() || !st.isDirectory())) throw Error('素材目录包含链接或非法节点。');
    }
    const newlyAdded = [];
    const writtenPaths = [];
    try {
      for (const entry of imports) {
        const rel = entry?.destPath;
        if (typeof rel !== 'string' || !SAFE_LIB_ASSET_RE.test(rel)) throw Error('不支持的内置音频目标路径。');
        const destFull = assertInsideWorkbench(scoped, join(root, rel));
        const existingStat = lstatSync(destFull, { throwIfNoEntry: false });
        if (existingStat) {
          if (existingStat.isSymbolicLink() || !existingStat.isFile()) throw Error('内置音频目标路径类型异常。');
          continue;
        }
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
        newlyAdded.push(rel);
      }
      return { addedRels: newlyAdded };
    } catch (error) {
      for (const p of writtenPaths) rmSync(p, { force: true });
      pruneEmptyLibraryDir();
      throw error;
    }
  }

  function restoreLibraryImports(addedRels = []) {
    if (!Array.isArray(addedRels) || !addedRels.length) return;
    const removeSet = new Set(addedRels.filter((r) => typeof r === 'string' && SAFE_LIB_ASSET_RE.test(r)));
    if (!removeSet.size) return;
    for (const rel of removeSet) {
      const full = assertInsideWorkbench(scoped, join(root, rel));
      rmSync(full, { force: true });
    }
    pruneEmptyLibraryDir();
  }

  const fixture = Object.freeze({
    folder: root,
    paths: Object.freeze(paths),
    projectId,
    name: basename(root),
    editorUrl,
    desktopMode,
    reloadInputs() { return 0; },
    verifyInputs() { return true; },
    acceptDesktopChanges() { return { changed: false }; },
    acceptTimeline(rev) { return rev == null || (typeof rev === 'string' && rev.length > 0) || Number.isInteger(rev); },
    applyCodeWrites,
    verifyCodeHashes,
    restoreCodeWrites,
    applyLibraryImports,
    restoreLibraryImports,
  });

  inPlaceSessions.add(fixture);
  return { fixture, readProject, studioOwner, startedStudio };
}

export const prepareInPlaceProject = bindInPlaceSession;
