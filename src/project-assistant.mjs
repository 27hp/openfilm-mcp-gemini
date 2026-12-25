import { WorkbenchError, errorDetails } from './i18n/errors.mjs';
import { currentLocale } from './i18n/node.mjs';
import { t } from './i18n/index.mjs';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WORKBENCH_ROOT, assertInsideWorkbench, oidcRuntimeEntry } from './config.mjs';
import { controller, serve } from './gemini-assistant.mjs';
import { bindInPlaceSession } from './in-place-session.mjs';
import { projectCopyInfo } from './project-copy.mjs';
import { openCopyInDesktop } from './auto-apply.mjs';
import { callProjectTool } from './mcp-project.mjs';
import { openBrowser } from './browser.mjs';
import {
  checkAgent,
  downloadNgrok,
  forgetNgrokAuthtoken,
  importSystemNgrokToken,
  ngrokSetupStatus,
  openNgrokCredentialDialog,
  saveNgrokDomain,
  savedNgrokDomain,
} from './ngrok.mjs';
import { startEditorReview } from './editor-review.mjs';
import { forgetWorkbenchGrant, hasWorkbenchGrant } from './project-grant.mjs';
import { verifiedCloudflared } from './cloudflared.mjs';
import { stopStudio } from './studio.mjs';
import { generatePreviewSheet } from './preview-sheet.mjs';
import {
  DEFAULT_KEYFRAME_OPTIONS,
  generateProjectKeyframes,
  isBuiltinShortAudio,
  normalizeKeyframeOptions,
  openFolderInExplorer,
} from './keyframes.mjs';

const isCopyId = (value) => typeof value === 'string' && /^review-[a-zA-Z0-9_-]{6}$/.test(value);

export async function projectController(folderOrId, worker, existing = false, {
  pickerUrl,
  projectLibrary,
  previews = false,
  autoApply,
  onOwnerChange,
  openFolder = openFolderInExplorer,
  onQuit,
  openCredentialDialog = openNgrokCredentialDialog,
} = {}) {
  const folder = isCopyId(folderOrId) && !existsSync(folderOrId)
    ? projectCopyInfo(folderOrId).folder
    : resolve(folderOrId);
  // Project sessions apply validated plans locally by default, keeping the
  // manual inbox available for offline and explicit fallback sessions.
  autoApply = autoApply === undefined ? Boolean(pickerUrl) : Boolean(autoApply);
  let bound = await bindInPlaceSession(folder, { autoApply, lazyDesktop: true });
  let copy = bound.fixture;
  let read = bound.readProject;
  let startedStudio = Boolean(bound.startedStudio);
  if (bound.studioOwner && !copy.desktopMode) onOwnerChange?.(bound.studioOwner);

  const initial = await read({ preflight: false });
  const { name, stage, duration, trackCount, clipCount, assets } = await callProjectTool(async () => initial, 'get_project_summary');
  const info = {
    name, stage, duration, trackCount, clipCount, existing, pickerUrl, previews,
    autoApply: Boolean(autoApply),
    videoCount: assets.filter((asset) => asset.kind === 'video').length,
    audioCount: assets.filter((asset) => asset.kind === 'audio').length,
  };
  let importing = false;
  let inbox;
  let local;
  let expiry;
  let kfAbort = null;
  let previewAbort = null;
  let localUrl = '';
  let preview = { running: false, outDir: '', file: '', name: '', frameCount: 0, note: '', error: '' };
  let ngrokTask = { running: false, phase: '', received: 0, total: null, percent: null, error: '', ok: false };
  let ngrokCredential = { phase: 'idle' };
  let ngrokDomain = savedNgrokDomain();
  let keyframes = {
    running: false,
    done: 0,
    total: 0,
    options: { ...DEFAULT_KEYFRAME_OPTIONS },
    outDir: '',
    files: [],
    imageCount: 0,
    audioCount: 0,
    totalFrames: 0,
    skippedCount: 0,
    maxAttachments: DEFAULT_KEYFRAME_OPTIONS.maxAttachments,
    packed: false,
    packedCount: 0,
    droppedCount: 0,
    note: '',
    error: '',
  };

  async function ensureSharedStudio() {
    const rebound = await bindInPlaceSession(folder, { autoApply: false, projectId: copy.projectId });
    copy = rebound.fixture;
    read = rebound.readProject;
    if (rebound.startedStudio) startedStudio = true;
    if (rebound.studioOwner) onOwnerChange?.(rebound.studioOwner);
    return copy;
  }

  const verifiedRead = async () => {
    copy.verifyInputs();
    const project = await read();
    copy.verifyInputs();
    return project;
  };

  async function finishLocal() {
    clearTimeout(expiry);
    if (inbox) await inbox.close();
    inbox = undefined;
    if (local) Object.assign(local, { active: false, phase: 'closed' });
  }

  async function pastePlan(text) {
    if (typeof text !== 'string' || !text.trim()) throw new WorkbenchError('PLAN_JSON_REQUIRED');
    importing = true;
    try {
      if (copy.desktopMode || !copy.editorUrl) await ensureSharedStudio();
      const check = await callProjectTool(verifiedRead, 'validate_plan', { plan: text });
      if (!check.ok) throw new WorkbenchError('PLAN_PREFLIGHT_FAILED', { details: check.errors.join(' ') });
      const status = { run: randomUUID(), active: true, offline: true, phase: 'local_review', calls: {}, reviewStage: null };
      inbox = await startEditorReview({
        fixture: copy,
        readProject: verifiedRead,
        creative: true,
        onChange: (stageName) => {
          status.reviewStage = stageName;
          if (['discarded', 'applied', 'failed', 'stale'].includes(stageName)) {
            clearTimeout(expiry);
            expiry = setTimeout(() => void finishLocal(), 3200);
          }
        },
      });
      const result = await inbox.submit(text);
      if (result.status !== 'pending_local_review') throw new WorkbenchError('PLAN_NOT_QUEUED');
      local = status;
      expiry = setTimeout(() => void finishLocal(), 2 * 60 * 60_000);
    } catch (error) {
      await finishLocal();
      throw error;
    } finally { importing = false; }
  }

  const tunnel = process.env.OPENFILM_TUNNEL || 'ngrok';
  function tunnelArgs() {
    if (tunnel === 'cloudflared') return ['--cloudflared', verifiedCloudflared()];
    if (tunnel !== 'ngrok') throw new WorkbenchError('TUNNEL_UNSUPPORTED');
    if (!worker) checkAgent();
    return ['--ngrok'];
  }

  const inner = controller(() => {
    const args = ['--assistant', '--project-dir', copy.folder, '--creative', '--review', ...tunnelArgs(), existing ? '--existing' : '--fresh'];
    if (info.previews) args.push('--previews');
    if (info.continuous) args.push('--remember');
    if (info.autoApply) args.push('--auto-apply');
    if (worker) return worker(args);
    if (!existsSync(oidcRuntimeEntry())) throw new WorkbenchError('OAUTH_RUNTIME_MISSING');
    return fork(join(WORKBENCH_ROOT, 'src/mcp-oidc-cli.mjs'), args, {
      cwd: WORKBENCH_ROOT,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
      env: { ...process.env, OPENFILM_LOCALE: currentLocale(), OPENFILM_LOCAL_APPROVAL_URL: localUrl, ...(ngrokDomain ? { OPENFILM_NGROK_DOMAIN: ngrokDomain } : {}) },
    });
  }, () => {}, { project: true, hasGrants: () => !!pickerUrl && hasWorkbenchGrant(), forgetGrants: forgetWorkbenchGrant });

  function snapshot() {
    const locale = currentLocale();
    const localize = (state) => state.errorCode ? { ...state, error: t(state.errorCode, state.errorParams, locale) } : { ...state };
    const state = {
      ...inner.snapshot(),
      ...local,
      info,
      keyframes: { ...localize(keyframes), options: { ...keyframes.options }, files: [...keyframes.files] },
      preview: localize(preview),
      ngrok: { ...ngrokSetupStatus(), task: localize(ngrokTask), credential: localize(ngrokCredential) },
      ngrokDomain,
    };
    state.canReconnect = !!pickerUrl && !state.active && state.phase === 'closed'
      && (!state.reviewStage || ['discarded', 'pending'].includes(state.reviewStage)
        || (info.continuous && state.reviewStage === 'applied') || info.autoApply);
    return state;
  }

  return {
    snapshot,
    tunnelReady() {
      try { tunnelArgs(); return true; } catch { return false; }
    },
    setLocalUrl(url) { localUrl = url; },
    async command({ action, value, run, ...extra }) {
      if (importing) throw new WorkbenchError('PLAN_VALIDATING');
      if (action === 'exportKeyframes') {
        if (keyframes.running) throw new WorkbenchError('KEYFRAMES_BUSY');
        const opts = normalizeKeyframeOptions(value);
        const shouldOpen = value?.openFolder !== false;
        copy.reloadInputs();
        const latest = await read();
        const sum = await callProjectTool(async () => latest, 'get_project_summary');
        const candidates = sum.assets.filter((a) => !isBuiltinShortAudio(a));
        const hasTarget = opts.audioMode === 'audio_only'
          ? candidates.some((a) => a.kind === 'video' || a.kind === 'audio')
          : candidates.some((a) => a.kind === 'video') || (['waveform', 'waveform_bgm', 'waveform_all'].includes(opts.audioMode) && candidates.some((a) => a.kind === 'audio'));
        if (!hasTarget) {
          throw new WorkbenchError(opts.audioMode === 'audio_only' ? 'AUDIO_SOURCE_MISSING' : 'VIDEO_SOURCE_MISSING');
        }
        const ctrl = new AbortController();
        kfAbort = ctrl;
        keyframes = {
          running: true,
          done: 0,
          total: 0,
          options: opts,
          outDir: '',
          files: [],
          imageCount: 0,
          audioCount: 0,
          totalFrames: 0,
          skippedCount: 0,
          maxAttachments: opts.maxAttachments,
          packed: false,
          packedCount: 0,
          droppedCount: 0,
          note: '',
          error: '',
        };
        void (async () => {
          try {
            const res = await generateProjectKeyframes(copy, sum.assets, opts, {
              signal: ctrl.signal,
              onProgress: ({ done, total }) => {
                keyframes.done = done;
                keyframes.total = total;
              },
            });
            if (ctrl.signal.aborted) return;
            keyframes = {
              running: false,
              done: keyframes.total,
              total: keyframes.total,
              options: res.options,
              outDir: res.outDir,
              files: res.files,
              imageCount: res.imageCount,
              audioCount: res.audioCount,
              totalFrames: res.totalFrames,
              skippedCount: res.skippedCount,
              maxAttachments: res.maxAttachments,
              packed: res.packed,
              packedCount: res.packedCount,
              droppedCount: res.droppedCount,
              note: res.note,
              error: '',
            };
            if (shouldOpen) openFolder(res.outDir);
          } catch (err) {
            if (ctrl.signal.aborted) {
              keyframes.running = false;
              return;
            }
            keyframes.running = false;
            Object.assign(keyframes, errorDetails(err, currentLocale(), 'KEYFRAMES_EXPORT_FAILED'));
          }
        })();
        return;
      }
      if (action === 'openKeyframesDir') {
        if (!keyframes.outDir) throw new WorkbenchError('KEYFRAMES_REQUIRED');
        const dir = assertInsideWorkbench({ data: copy.folder }, keyframes.outDir);
        const res = openFolder(dir);
        if (!res?.ok) throw new WorkbenchError('EXPORT_FOLDER_OPEN_FAILED');
        return;
      }
      if (action === 'exportPreviewSheet') {
        if (preview.running) throw new WorkbenchError('PREVIEW_BUSY');
        copy.reloadInputs();
        const count = Math.min(24, Math.max(1, Math.round(Number(value?.count) || 12)));
        const shouldOpen = value?.openFolder !== false;
        const ctrl = new AbortController();
        previewAbort = ctrl;
        preview = { running: true, outDir: '', file: '', name: '', frameCount: 0, note: '', error: '' };
        void (async () => {
          try {
            const res = await generatePreviewSheet(copy.folder, { count, signal: ctrl.signal });
            if (ctrl.signal.aborted) return;
            preview = {
              running: false,
              outDir: res.outDir,
              file: res.file,
              name: res.name,
              frameCount: res.frameCount,
              note: res.note,
              error: '',
            };
            if (shouldOpen) openFolder(res.outDir);
          } catch (err) {
            if (ctrl.signal.aborted) {
              preview.running = false;
              return;
            }
            preview.running = false;
            Object.assign(preview, errorDetails(err, currentLocale(), 'PREVIEW_EXPORT_FAILED'));
          }
        })();
        return;
      }
      if (action === 'openPreviewDir') {
        if (!preview.outDir) throw new WorkbenchError('PREVIEW_REQUIRED');
        const dir = assertInsideWorkbench({ data: copy.folder }, preview.outDir);
        const res = openFolder(dir);
        if (!res?.ok) throw new WorkbenchError('EXPORT_FOLDER_OPEN_FAILED');
        return;
      }
      if (action === 'downloadNgrok') {
        if (ngrokTask.running) throw new WorkbenchError('NGROK_DOWNLOAD_BUSY');
        if (ngrokCredential.phase === 'awaiting_user') throw new WorkbenchError('NGROK_DIALOG_BUSY');
        ngrokTask = { running: true, phase: 'download', received: 0, total: null, percent: null, error: '', ok: false };
        void (async () => {
          try {
            const res = await downloadNgrok({
              onProgress: (event) => {
                if (!ngrokTask.running) return;
                if (event.phase) ngrokTask.phase = event.phase;
                if (Number.isFinite(event.received)) ngrokTask.received = event.received;
                if (event.total !== undefined) ngrokTask.total = event.total;
                if (event.percent !== undefined) ngrokTask.percent = event.percent;
              },
            });
            ngrokTask = res.ok
              ? { running: false, phase: 'done', received: 0, total: null, percent: 100, error: '', ok: true }
              : { running: false, phase: 'error', received: 0, total: null, percent: null, ...errorDetails(res.error && Error(res.error), currentLocale(), 'NGROK_DOWNLOAD_FAILED'), ok: false };
          } catch (err) {
            ngrokTask = {
              running: false,
              phase: 'error',
              received: 0,
              total: null,
              percent: null,
              ...errorDetails(err, currentLocale(), 'NGROK_DOWNLOAD_FAILED'),
              ok: false,
            };
          }
        })();
        return;
      }
      if (action === 'importSystemNgrokToken') {
        if (value !== undefined || run !== undefined || Object.keys(extra).length) throw new WorkbenchError('NGROK_IMPORT_NO_PARAMS');
        if (ngrokCredential.phase === 'awaiting_user') throw new WorkbenchError('NGROK_DIALOG_BUSY');
        if (ngrokSetupStatus().credentialReady) return;
        const result = importSystemNgrokToken();
        ngrokCredential = result.ok ? { phase: 'saved' } : { phase: 'error', error: result.error };
        return;
      }
      if (action === 'configureNgrokToken') {
        if (value !== undefined || run !== undefined || Object.keys(extra).length) {
          throw new WorkbenchError('NGROK_DIALOG_REQUIRED');
        }
        if (ngrokTask.running) throw new WorkbenchError('NGROK_DOWNLOAD_BUSY');
        if (ngrokCredential.phase === 'awaiting_user') return;
        ngrokCredential = { phase: 'awaiting_user' };
        void (async () => {
          try {
            const result = await openCredentialDialog();
            ngrokCredential = result.ok ? { phase: 'saved' }
              : result.code === 'cancelled' ? { phase: 'cancelled' }
              : { phase: 'error', error: result.error, ...(result.errorCode && { errorCode: result.errorCode, errorParams: result.errorParams }) };
          } catch {
            ngrokCredential = { phase: 'error', ...errorDetails(new WorkbenchError('NGROK_DIALOG_FAILED'), currentLocale()) };
          }
        })();
        return;
      }
      if (action === 'openNgrokDashboard') {
        const opened = await openBrowser('https://dashboard.ngrok.com/get-started/your-authtoken');
        if (!opened?.ok) throw new WorkbenchError('NGROK_DASHBOARD_FAILED');
        return;
      }
      if (action === 'saveNgrokDomain') {
        ngrokDomain = saveNgrokDomain(value);
        return;
      }
      if (action === 'forgetNgrokToken') {
        if (ngrokCredential.phase === 'awaiting_user') throw new WorkbenchError('NGROK_DIALOG_BUSY');
        const res = forgetNgrokAuthtoken();
        if (!res.ok) {
          if (res.error) throw Error(res.error);
          throw new WorkbenchError('NGROK_CREDENTIAL_REMOVE_FAILED');
        }
        ngrokCredential = { phase: 'idle' };
        return;
      }
      if (action === 'quitWorkbench') {
        if (!onQuit) throw new WorkbenchError('WORKBENCH_QUIT_UNAVAILABLE');
        onQuit();
        return;
      }
      if (local) {
        if (run !== local.run || !local.active) throw new WorkbenchError('REVIEW_ENDED');
        if (action === 'stop') return finishLocal();
        if (action === 'openEditor') return openBrowser(copy.editorUrl);
        throw new WorkbenchError('REVIEW_ALREADY_PENDING');
      }
      if (action === 'pastePlan') {
        if (pickerUrl) throw new WorkbenchError('PLAN_MCP_ONLY');
        const s = inner.snapshot();
        if (s.active || run !== s.run || (s.run && s.phase !== 'closed') || s.reviewStage === 'applied') {
          throw new WorkbenchError('DISCONNECT_AND_VERIFY');
        }
        return pastePlan(value);
      }
      if (action === 'forget' && pickerUrl) {
        inner.command({ action, run });
        info.continuous = false;
        return;
      }
      if (action === 'connect') {
        if (ngrokCredential.phase === 'awaiting_user') throw new WorkbenchError('NGROK_DIALOG_BUSY');
        const state = snapshot();
        if (run !== state.run || (state.run && !state.canReconnect)) {
          throw new WorkbenchError('CONNECTION_ALREADY_USED');
        }
        const wantAutoApply = typeof value?.autoApply === 'boolean' ? value.autoApply : info.autoApply;
        if (state.run || state.forgotten) {
          copy.reloadInputs();
          copy.acceptDesktopChanges();
          if (!wantAutoApply) {
            const fresh = await ensureSharedStudio();
            if (fresh.projectId !== copy.projectId || snapshot().run !== run || snapshot().active) {
              throw new WorkbenchError('PROJECT_OR_CONNECTION_CHANGED');
            }
          }
        } else {
          copy.verifyInputs();
        }
        info.continuous = !!pickerUrl && value?.continuous === true;
        info.autoApply = wantAutoApply;
        if (pickerUrl && typeof value?.previews === 'boolean') info.previews = value.previews;
        return inner.command({
          action: 'startCreative',
          provider: tunnel === 'cloudflared' ? 'cloudflare' : 'ngrok',
          fresh: !existing && tunnel === 'ngrok',
          remember: info.continuous,
          run,
        });
      }
      if (action === 'openDesktop' && info.autoApply && !inner.snapshot().active) {
        await openCopyInDesktop(copy);
        return;
      }
      if (!['stop', 'openEditor', 'openDesktop', 'undoLast', 'redirect', 'approve', 'approvePending'].includes(action)) {
        throw new WorkbenchError('PROJECT_ASSISTANT_ONLY');
      }
      return inner.command({ action, value, run });
    },
    async close() {
      kfAbort?.abort();
      previewAbort?.abort();
      await finishLocal();
      await inner.close();
      if (startedStudio && !copy.desktopMode) {
        await stopStudio(copy.paths).catch(() => {});
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const control = await projectController(process.argv[2], undefined, !process.argv.includes('--fresh'), {
    onQuit: () => setTimeout(() => void close(), 80),
  });
  const app = await serve(control, 0, true);
  let closing;
  const close = () => {
    closing ??= app.close().catch(() => {
      console.error('本机助手未能正常退出。');
      process.exitCode = 1;
    });
    return closing;
  };
  console.log('单次工程助手 ' + app.url);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void close());
  if (!process.argv.includes('--no-open')) await openBrowser(app.url);
}
