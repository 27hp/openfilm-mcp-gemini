import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  assertInsideWorkbench, dataPaths, isInside, OPENFILM_DIR,
  readOpenfilmVersion, runtimes, SUPPORTED_OPENFILM_VERSIONS,
} from './config.mjs';
import { desktopStudio } from './desktop-target.mjs';
import { getOpenfilmAudioAdapter, warmOpenfilmAudioLibrary } from './library-audio.mjs';
import { bindProject, collectProjectCodeFiles, previewPlan, probeImageSize } from './mcp-project.mjs';
import { bindProjectSession, projectCopyInfo } from './project-copy.mjs';
import { inspectStudio, openInStudio, stopStudio, studioApi } from './studio.mjs';
import { stable } from '../plugin/web-ai-bridge/core/media.mjs';
import { PlanError, readPlan } from '../plugin/web-ai-bridge/core/plan.mjs';
import { restoreOps } from '../plugin/web-ai-bridge/core/restore.mjs';

const native = (path) => import(pathToFileURL(join(OPENFILM_DIR, path)).href);
const runFile = promisify(execFile);

const BUILTIN_TEXT_REL = 'saved/openfilm/text-text/text.html';
const BUILTIN_WHITE_REL = 'transitions/white.html';

const fingerprint = (value) => createHash('sha256').update(stable(value)).digest('hex');
export const planFingerprint = ({ project, rev, ops }) => fingerprint({ project, rev, ops });
const keyOf = (run) => run?.agentKey ?? run?.key;

const safeRelative = (path, listedFile = false) => typeof path === 'string' && (listedFile || !path.includes('#'))
  && /^[^\\/:?%\x00-\x1f]+(?:\/[^\\/:?%\x00-\x1f]+)*$/.test(path)
  && path.split('/').every((part) => part === part.trim() && !part.endsWith('.'));

function refuseLinkedFiles(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('原型仅支持没有链接文件的工程。');
    if (entry.isDirectory()) refuseLinkedFiles(join(folder, entry.name));
  }
}

function durationReader(project) {
  const { ffmpegDir } = runtimes();
  const cache = new Map();
  const binary = ffmpegDir && join(ffmpegDir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  async function probe(path) {
    try {
      const { stdout } = await runFile(binary, [
        '-v', 'error', '-protocol_whitelist', 'file',
        '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,flac,ogg,aac,mpeg,mpegts,asf,flv,aiff',
        '-show_entries', 'format=duration:stream=codec_type,width,height,duration:stream_disposition=attached_pic:stream_side_data=rotation',
        '-of', 'json', join(project, path),
      ], { timeout: 2500, windowsHide: true, maxBuffer: 8192, encoding: 'utf8' });
      const { streams = [], format } = JSON.parse(stdout);
      const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
      const audio = streams.find((s) => s.codec_type === 'audio');
      const duration = (stream) => {
        const seconds = Number(stream?.duration) || Number(format?.duration);
        return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
      };
      const metadata = { durationMs: duration(video ?? audio) };
      if (video) {
        const rotation = video.side_data_list?.find((item) => item.rotation != null)?.rotation ?? 0;
        const swap = Math.abs(rotation) % 180 === 90;
        metadata.w = swap ? video.height : video.width;
        metadata.h = swap ? video.width : video.height;
        metadata.audioMs = audio ? duration(audio) : 0;
      }
      return metadata;
    } catch { /* Missing or unreadable metadata stays unknown. */ }
  }
  return async (files, preflight) => {
    for (const file of files) {
      if (file.kind === 'image' && !(file.w > 0 && file.h > 0)) {
        const path = assertInsideWorkbench({ data: project }, join(project, file.path), '素材');
        const dims = probeImageSize(path);
        if (dims && dims.w > 0 && dims.h > 0) Object.assign(file, dims);
      }
    }
    if (!binary) return;
    const pending = files.filter((f) => ['video', 'audio'].includes(f.kind) && !f.endless && (f.kind === 'video' || !(f.durationMs > 0)));
    const startUntil = Date.now() + (preflight ? 20000 : 4000);
    let next = 0;
    const worker = async () => {
      while (next < pending.length) {
        const file = pending[next++];
        const path = assertInsideWorkbench({ data: project }, join(project, file.path), '素材');
        const stat = lstatSync(path);
        if (!stat.isFile()) continue;
        const key = JSON.stringify([file.path, stat.size, stat.mtimeMs, stat.ctimeMs]);
        if (!cache.has(key)) {
          if (Date.now() >= startUntil) continue;
          if (cache.size >= 512) cache.delete(cache.keys().next().value);
          cache.set(key, probe(file.path));
        }
        Object.assign(file, await cache.get(key));
      }
    };
    await Promise.all([worker(), worker()]);
  };
}

/**
 * Bind an isolated project copy directly for Desktop-exclusive mode without
 * requiring or starting an isolated workbench Studio on the same folder.
 */
export async function bindDesktopProject(folder, { paths = dataPaths(), projectId: expectedId } = {}) {
  const project = assertInsideWorkbench(paths, resolve(folder), 'MCP 工程');
  if (dirname(project).toLowerCase() !== paths.library.toLowerCase() || !isInside(paths.library, project)) {
    throw new Error('请选择工作台 Projects 下的一个工程文件夹。');
  }
  if (!SUPPORTED_OPENFILM_VERSIONS.includes(readOpenfilmVersion())) {
    throw new Error('请确认本机 OpenFilm 为受支持的 0.5.7 或 0.5.8 版本。');
  }
  const identityFile = join(project, '.openfilm', 'id');
  const identify = () => {
    assertInsideWorkbench(paths, identityFile, 'MCP 工程 ID');
    return readFileSync(identityFile, 'utf8').trim();
  };
  const id = identify();
  if (!/^[\w-]{6,80}$/.test(id) || (expectedId && id !== expectedId)) {
    throw new Error('工程尚未登记或工程 ID 无效。');
  }
  const [filmModule, operations, fileModule, settingsModule, refs] = await Promise.all([
    native('plugins/film/server/film.mjs'),
    native('plugins/film/server/ops.mjs'),
    native('studio/server/files.mjs'),
    native('plugins/film/server/project-settings.mjs'),
    native('src/media-links.mjs'),
  ]);
  const addDurations = durationReader(project);
  return async function readDesktopBoundProject({ preflight = false } = {}) {
    if (identify() !== id) throw new Error('工程身份已变化，请重新绑定。');
    refuseLinkedFiles(project);
    if (refs.mediaReferences(project).length) throw new Error('原型仅支持所有素材保存在工程内的工程。');
    const [film, listing, settings] = await Promise.all([
      filmModule.readProjectFilm(project),
      fileModule.listFiles(project),
      settingsModule.readProjectSettings(project),
    ]);
    if (!film.value && film.text.trim()) throw new Error('当前工程的 film.html 无法解析。');
    const files = [...listing.files, ...listing.pages.filter((page) => !page.part).map((page) => ({ ...page, kind: 'mg' }))]
      .filter((file) => safeRelative(file.path, true) && existsSync(join(project, file.path)) && lstatSync(join(project, file.path)).isFile())
      .map(({ path, kind, durationMs, endless, w, h, fps }) => ({ path, kind, durationMs, endless, w, h, fps }));
    await addDurations(files, preflight);
    if (preflight) await warmOpenfilmAudioLibrary();
    const audioAdapter = await getOpenfilmAudioAdapter();
    const hasTextAsset = existsSync(join(project, BUILTIN_TEXT_REL));
    const hasWhiteTransition = existsSync(join(project, BUILTIN_WHITE_REL));
    const codeFiles = collectProjectCodeFiles(project, listing);
    const input = {
      projectId: id, name: basename(project), rev: film.rev, film: film.value,
      files, codeFiles, fps: settings.fps, hasTextAsset, hasWhiteTransition,
      hasAudioLibrary: Boolean(audioAdapter?.supported),
      audioCatalogCounts: audioAdapter?.counts ?? null,
      audioAdapter,
    };
    return { input, applyOps: operations.applyOps };
  };
}

function verifyDesktopOpened(opened, fixture) {
  const project = opened?.project;
  if (!project || project.id !== fixture.projectId || typeof project.path !== 'string' || resolve(project.path) !== resolve(fixture.folder)) {
    throw new Error('未能确认桌面版打开的是当前独立副本。');
  }
}

export async function wakeDesktopWindow(desk, fixture, { openStudio = openInStudio, wait = delay } = {}) {
  const key = keyOf(desk);
  let opened = await openStudio(desk, { path: fixture.folder, now: true, waitForPage: true, key });
  verifyDesktopOpened(opened, fixture);
  for (let attempt = 0; attempt < 4 && !(opened?.pages > 0); attempt++) {
    await wait(400);
    opened = await openStudio(desk, { path: fixture.folder, now: true, waitForPage: true, key });
    verifyDesktopOpened(opened, fixture);
  }
  return { ok: true, visible: Boolean(opened?.pages > 0) };
}

export async function openCopyInDesktop(fixture, { findDesktop = desktopStudio, openStudio = openInStudio, wait = delay } = {}) {
  const desk = await findDesktop({ launch: true });
  if (!desk) throw new Error('未能启动或连接本机 OpenFilm 桌面版。');
  return wakeDesktopWindow(desk, fixture, { openStudio, wait });
}

/**
 * Prepare a single-Studio session for `--auto-apply`:
 * If OpenFilm Desktop is available, stop any isolated Studio watching this copy
 * first so only Desktop manages the folder; otherwise gracefully fall back to
 * the copy's isolated Studio.
 */
export async function prepareAutoApplyProject(copyId, {
  findDesktop = desktopStudio,
  openStudio = openInStudio,
  callApi = studioApi,
  inspect = inspectStudio,
  stopIsolated = stopStudio,
} = {}) {
  const info = projectCopyInfo(copyId);
  const desk = await findDesktop({ launch: true });
  let fixture;
  let bound;
  if (desk) {
    if ((await inspect(info.paths)).running) {
      await stopIsolated(info.paths);
    }
    fixture = await bindProjectSession(copyId, {
      desktop: true, launchDesktop: false, findDesktop: async () => desk, openStudio,
    });
    bound = await bindDesktopProject(fixture.folder, { paths: fixture.paths, projectId: fixture.projectId });
  } else {
    fixture = await bindProjectSession(copyId, {
      desktop: true, launchDesktop: false, fallbackToIsolated: true, findDesktop: async () => null, openStudio,
    });
    bound = await bindProject(fixture.folder, fixture.paths);
  }
  const readProject = async (options) => {
    const liveDesk = await findDesktop({ launch: false });
    if (liveDesk) {
      await callApi(liveDesk, '/api/projects/' + encodeURIComponent(fixture.projectId), {
        method: 'GET', key: keyOf(liveDesk),
      }).catch(() => {});
    }
    fixture.acceptDesktopChanges();
    const result = await bound(options);
    fixture.verifyInputs();
    return result;
  };
  return { fixture, readProject };
}

export function createAutoApplier({
  fixture,
  readProject,
  findDesktop = desktopStudio,
  openStudio = openInStudio,
  callApi = studioApi,
  inspect = inspectStudio,
  wait = delay,
  pushToDesktop = true,
  onChange = () => {},
  onApplied = () => {},
}) {
  const STALE_MESSAGE = '时间线已更新，请重新调用 get_timeline 读取最新版本后再预检提交。';
  const appliedByFingerprint = new Map();
  let initialHistorySaved = false;
  let appliedCount = 0;
  let lastAppliedRev = null;
  let lastUndo = null;
  let closed = false;
  let queue = Promise.resolve();

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function saveHistory(run, message) {
    try {
      await callApi(run, `/api/projects/${encodeURIComponent(fixture.projectId)}/history/save`, {
        method: 'POST', key: keyOf(run), body: { message },
      });
      return true;
    } catch {
      return false;
    }
  }

  async function settleDesktop(desk) {
    const key = keyOf(desk);
    try {
      await callApi(desk, `/api/projects/${encodeURIComponent(fixture.projectId)}`, { method: 'GET', key });
    } catch (err) {
      if (err?.status === 404) {
        const opened = await openStudio(desk, { path: fixture.folder, now: false, key });
        verifyDesktopOpened(opened, fixture);
        await callApi(desk, `/api/projects/${encodeURIComponent(fixture.projectId)}`, { method: 'GET', key }).catch(() => {});
      }
    }
  }

  async function resolveWriter() {
    if (pushToDesktop) {
      const desk = await findDesktop({ launch: true });
      if (desk) {
        await settleDesktop(desk);
        return { writer: desk, isDesktop: true };
      }
    }
    const isolated = await inspect(fixture.paths);
    if (isolated?.running && isolated.run) {
      return { writer: isolated.run, isDesktop: false };
    }
    return { writer: null, isDesktop: false };
  }

  function codeHashesStillMatch(afterCodeHashes) {
    if (!(afterCodeHashes instanceof Map) || !afterCodeHashes.size) return true;
    for (const [rel, expected] of afterCodeHashes) {
      const full = assertInsideWorkbench({ data: fixture.folder }, join(fixture.folder, rel));
      const st = lstatSync(full, { bigint: true, throwIfNoEntry: false });
      if (!st) {
        if (expected !== null) return false;
        continue;
      }
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n) return false;
      const actual = createHash('sha256').update(readFileSync(full)).digest('hex');
      if (actual !== expected) return false;
    }
    return true;
  }

  function submit(planText) {
    return enqueue(async () => {
      if (closed) return { ok: false, errors: ['当前连接已关闭。'] };
      const { writer, isDesktop } = await resolveWriter();
      if (fixture.acceptDesktopChanges) fixture.acceptDesktopChanges();
      else fixture.verifyInputs();
      const live = await readProject();
      const binding = { project: live.input.projectId, rev: live.input.rev };

      let rawPlan;
      try {
        rawPlan = readPlan(planText).plan;
      } catch (error) {
        if (!(error instanceof PlanError)) throw error;
        return { ...binding, ok: false, errors: ['无法解析 openfilm_plan JSON。'] };
      }

      if (rawPlan.openfilm_plan === 1 && rawPlan.project === binding.project && Array.isArray(rawPlan.ops)) {
        const rawFp = planFingerprint({ project: rawPlan.project, rev: rawPlan.rev, ops: rawPlan.ops });
        const previous = appliedByFingerprint.get(rawFp);
        if (previous && live.input.rev === previous.appliedRev && codeHashesStillMatch(previous.afterCodeHashes)) {
          return {
            ...previous.result,
            fingerprint: rawFp,
            status: 'already_applied',
            appliedRev: previous.appliedRev,
            desktopPushed: previous.desktopPushed,
            desktopVisible: previous.desktopVisible,
            appliedCount: previous.appliedCount,
          };
        }
        if (typeof rawPlan.rev === 'string' && rawPlan.rev !== live.input.rev) {
          onChange('stale');
          return { ...binding, ok: false, errors: [STALE_MESSAGE] };
        }
      }

      const { plan, compiled, result } = previewPlan(live, planText);
      if (!result.ok) return result;
      if (compiled.searchOnly) {
        return {
          ...binding,
          ok: false,
          ...(compiled.libraryMatches?.length ? { libraryMatches: compiled.libraryMatches } : {}),
          errors: ['当前方案仅查询了内置音效/配乐候选（见 libraryMatches），请结合匹配的 cid 与 dur 补充 sfx 或 insert 时间线操作后再调用 submit_plan。'],
        };
      }
      if (live.input.rev !== plan.rev) {
        onChange('stale');
        return { ...binding, ok: false, errors: [STALE_MESSAGE] };
      }

      const fp = planFingerprint(plan);
      const existing = appliedByFingerprint.get(fp);
      if (existing && live.input.rev === existing.appliedRev && codeHashesStillMatch(existing.afterCodeHashes)) {
        return {
          ...existing.result,
          fingerprint: fp,
          status: 'already_applied',
          appliedRev: existing.appliedRev,
          desktopPushed: existing.desktopPushed,
          desktopVisible: existing.desktopVisible,
          appliedCount: existing.appliedCount,
        };
      }

      if (!writer) {
        return { ...binding, ok: false, errors: ['未检测到可用的本机 OpenFilm 桌面版或隔离工作台。'] };
      }

      if (!initialHistorySaved) {
        await saveHistory(writer, '初始版本（原工程副本）');
        initialHistorySaved = true;
      } else if (appliedCount > 0 && lastAppliedRev && live.input.rev !== lastAppliedRev) {
        appliedByFingerprint.clear();
        await saveHistory(writer, 'AI 修改前手动调整');
      }

      const libraryImports = compiled.libraryImports ?? [];
      let libImportReceipt = { addedRels: [] };
      if (libraryImports.length) {
        if (typeof fixture.applyLibraryImports !== 'function' || typeof live.input.audioAdapter?.fetchItemFile !== 'function') {
          return { ...binding, ok: false, errors: ['当前会话不支持导入内置音效或配乐库。'] };
        }
        try {
          libImportReceipt = await fixture.applyLibraryImports(libraryImports, live.input.audioAdapter.fetchItemFile);
          await callApi(writer, `/api/projects/${encodeURIComponent(fixture.projectId)}/files`, {
            method: 'GET', key: keyOf(writer),
          }).catch(() => {});
        } catch {
          onChange('failed');
          return { ...binding, ok: false, errors: ['下载或导入 OpenFilm 内置音效/配乐失败，请检查本机网络后重试。'] };
        }
      }

      const pageWrites = compiled.pageWrites ?? [];
      let codeWriteReceipt = { snapshots: [], afterHashes: new Map() };
      if (pageWrites.length) {
        if (typeof fixture.applyCodeWrites !== 'function') {
          if (libImportReceipt.addedRels.length) {
            try { fixture.restoreLibraryImports?.(libImportReceipt.addedRels); } catch { /* ignore */ }
          }
          return { ...binding, ok: false, errors: ['当前会话不支持写入自定义代码页面。'] };
        }
        try {
          codeWriteReceipt = fixture.applyCodeWrites(pageWrites);
          await callApi(writer, `/api/projects/${encodeURIComponent(fixture.projectId)}/files`, {
            method: 'GET', key: keyOf(writer),
          }).catch(() => {});
        } catch {
          if (libImportReceipt.addedRels.length) {
            try { fixture.restoreLibraryImports?.(libImportReceipt.addedRels); } catch { /* ignore */ }
          }
          onChange('failed');
          return { ...binding, ok: false, errors: ['写入自定义代码页面失败，请检查文件路径后重试。'] };
        }
      }

      const editRoute = `/api/plugins/film/projects/${encodeURIComponent(fixture.projectId)}/edit`;
      const beforeFilm = structuredClone(live.input.film ?? { stage: { w: 1920, h: 1080 }, tracks: [] });
      const beforeRev = live.input.rev;
      let rev = beforeRev;
      let nowFilm = beforeFilm;

      for (let k = 0; k < compiled.batches.length; k++) {
        try {
          const done = await callApi(writer, editRoute, {
            method: 'POST', key: keyOf(writer), body: { base: rev, ops: compiled.batches[k] },
          });
          if (done?.rebased) {
            lastUndo = null;
            if (codeWriteReceipt.snapshots.length) {
              try { fixture.restoreCodeWrites?.(codeWriteReceipt.snapshots); } catch { /* ignore */ }
            }
            if (libImportReceipt.addedRels.length) {
              try { fixture.restoreLibraryImports?.(libImportReceipt.addedRels); } catch { /* ignore */ }
            }
            fixture.acceptDesktopChanges?.();
            onChange('stale');
            return { project: binding.project, rev: done.rev ?? binding.rev, ok: false, errors: [STALE_MESSAGE] };
          }
          if (typeof done?.rev !== 'string' || !done.rev) {
            throw new Error('Invalid edit response');
          }
          rev = done.rev;
          if (done.value) {
            nowFilm = done.value;
          } else {
            fixture.acceptDesktopChanges?.();
            nowFilm = (await readProject()).input.film ?? nowFilm;
          }
        } catch {
          if (codeWriteReceipt.snapshots.length) {
            try { fixture.restoreCodeWrites?.(codeWriteReceipt.snapshots); } catch { /* best-effort rollback */ }
          }
          if (libImportReceipt.addedRels.length) {
            try { fixture.restoreLibraryImports?.(libImportReceipt.addedRels); } catch { /* best-effort rollback */ }
          }
          if (k > 0) {
            try {
              const rollbackOps = restoreOps(beforeFilm, nowFilm);
              if (rollbackOps.length) {
                const rolled = await callApi(writer, editRoute, {
                  method: 'POST', key: keyOf(writer), body: { base: rev, ops: rollbackOps, undo: true },
                });
                if (!rolled?.rebased && typeof rolled?.rev === 'string') {
                  fixture.acceptTimeline(rolled.rev);
                } else {
                  fixture.acceptDesktopChanges?.();
                }
              }
            } catch {
              fixture.acceptDesktopChanges?.();
            }
            onChange('failed');
            return { ...binding, ok: false, errors: ['应用多步剪辑方案时中途失败，已自动回滚到修改前状态。'] };
          }
          fixture.acceptDesktopChanges?.();
          onChange('failed');
          return { ...binding, ok: false, errors: ['编辑器拒绝了本次修改，请重新读取时间线后再试。'] };
        }
      }

      if (compiled.batches.length) {
        fixture.acceptTimeline(rev);
      } else {
        fixture.acceptDesktopChanges?.();
      }
      let desktopPushed = false;
      let desktopVisible = false;
      if (isDesktop) {
        desktopPushed = true;
        const wake = await wakeDesktopWindow(writer, fixture, { openStudio, wait }).catch(() => ({ visible: false }));
        desktopVisible = wake.visible;
      }

      const summary = typeof plan.summary === 'string' ? plan.summary : '';
      lastUndo = {
        beforeFilm,
        beforeRev,
        afterRev: rev,
        summary,
        codeSnapshots: codeWriteReceipt.snapshots,
        afterCodeHashes: codeWriteReceipt.afterHashes,
        addedLibraryRels: libImportReceipt.addedRels,
      };
      lastAppliedRev = rev;
      appliedCount += 1;
      appliedByFingerprint.set(fp, {
        result,
        fingerprint: fp,
        appliedRev: rev,
        afterCodeHashes: codeWriteReceipt.afterHashes,
        desktopPushed,
        desktopVisible,
        appliedCount,
      });

      onChange('applied');
      onApplied({
        appliedCount, appliedRev: rev, desktopPushed, desktopVisible, summary, canUndo: true,
      });

      const historyMessage = `Gemini: ${summary || 'AI 剪辑修改'}`;
      const expectedRevForHistory = rev;
      void enqueue(async () => {
        if (closed) return;
        try {
          if (fixture.acceptDesktopChanges) fixture.acceptDesktopChanges();
          const current = await readProject();
          if (current.input.rev !== expectedRevForHistory) return;
        } catch {
          return;
        }
        await saveHistory(writer, historyMessage);
      });

      return {
        ...result,
        fingerprint: fp,
        status: 'applied_to_copy',
        appliedRev: rev,
        desktopPushed,
        desktopVisible,
        appliedCount,
      };
    });
  }

  function undoLast() {
    return enqueue(async () => {
      if (closed) throw new Error('当前连接已关闭。');
      if (!lastUndo) throw new Error('当前没有可撤销的 AI 修改。');
      const { writer, isDesktop } = await resolveWriter();
      if (!writer) throw new Error('未检测到可用的本机 OpenFilm 桌面版或隔离工作台。');
      if (fixture.acceptDesktopChanges) fixture.acceptDesktopChanges();
      else fixture.verifyInputs();
      const live = await readProject();
      if (live.input.rev !== lastUndo.afterRev) {
        lastUndo = null;
        throw new Error('应用 AI 方案后时间线已被手动修改，为避免覆盖你的手改，请在 OpenFilm 桌面版「版本历史」中恢复。');
      }
      const currentFilm = live.input.film ?? { stage: { w: 1920, h: 1080 }, tracks: [] };
      const ops = restoreOps(lastUndo.beforeFilm, currentFilm);
      if (lastUndo.codeSnapshots?.length) {
        fixture.verifyCodeHashes?.(lastUndo.codeSnapshots, lastUndo.afterCodeHashes);
      }
      let restoredRev = live.input.rev;
      if (ops.length) {
        const editRoute = `/api/plugins/film/projects/${encodeURIComponent(fixture.projectId)}/edit`;
        const restored = await callApi(writer, editRoute, {
          method: 'POST', key: keyOf(writer), body: { base: live.input.rev, ops, undo: true },
        });
        if (restored?.rebased || typeof restored?.rev !== 'string' || !restored.rev) {
          fixture.acceptDesktopChanges?.();
          throw new Error('时间线已有并发修改，请在编辑器内使用版本历史恢复。');
        }
        restoredRev = restored.rev;
        fixture.acceptTimeline(restoredRev);
      }
      if (lastUndo.codeSnapshots?.length && typeof fixture.restoreCodeWrites === 'function') {
        fixture.restoreCodeWrites(lastUndo.codeSnapshots, lastUndo.afterCodeHashes);
        await callApi(writer, `/api/projects/${encodeURIComponent(fixture.projectId)}/files`, {
          method: 'GET', key: keyOf(writer),
        }).catch(() => {});
      }
      if (lastUndo.addedLibraryRels?.length && typeof fixture.restoreLibraryImports === 'function') {
        fixture.restoreLibraryImports(lastUndo.addedLibraryRels);
        await callApi(writer, `/api/projects/${encodeURIComponent(fixture.projectId)}/files`, {
          method: 'GET', key: keyOf(writer),
        }).catch(() => {});
      }
      let desktopVisible = false;
      if (isDesktop) {
        const wake = await wakeDesktopWindow(writer, fixture, { openStudio, wait }).catch(() => ({ visible: false }));
        desktopVisible = wake.visible;
      }
      lastUndo = null;
      lastAppliedRev = restoredRev;
      appliedByFingerprint.clear();
      onApplied({
        appliedCount,
        appliedRev: restoredRev,
        desktopPushed: isDesktop,
        desktopVisible,
        summary: '',
        canUndo: false,
      });
      return { ok: true, restoredRev, desktopPushed: isDesktop, desktopVisible, canUndo: false };
    });
  }

  async function openDesktop() {
    return openCopyInDesktop(fixture, { findDesktop, openStudio, wait });
  }

  return {
    submit,
    undoLast,
    openDesktop,
    canUndo: () => Boolean(lastUndo),
    flush: () => queue,
    async close() {
      closed = true;
      await queue;
    },
  };
}
