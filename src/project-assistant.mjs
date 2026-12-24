import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { WORKBENCH_ROOT, assertInsideWorkbench, oidcRuntimeEntry, runtimes } from './config.mjs';
import { controller, serve } from './gemini-assistant.mjs';
import { bindProjectSession } from './project-copy.mjs';
import { bindDesktopProject, openCopyInDesktop } from './auto-apply.mjs';
import { bindProject, callProjectTool } from './mcp-project.mjs';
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
import { inspectStudio } from './studio.mjs';
import { saveCopyAsProject } from './desktop-copy.mjs';
import { generatePreviewSheet } from './preview-sheet.mjs';
import {
  DEFAULT_KEYFRAME_OPTIONS,
  generateProjectKeyframes,
  isBuiltinShortAudio,
  normalizeKeyframeOptions,
  openFolderInExplorer,
} from './keyframes.mjs';

const runFile = promisify(execFile);

export async function projectController(id, worker, existing=false, {
  pickerUrl, projectLibrary, previews=false, autoApply, onOwnerChange, openFolder=openFolderInExplorer,
  onQuit, openCredentialDialog=openNgrokCredentialDialog,
} = {}) {
  // Project sessions are intended to apply validated plans locally. Keep the
  // manual inbox available for offline and explicit fallback sessions, while
  // making a connected project default to the direct Desktop path.
  autoApply = autoApply === undefined ? Boolean(pickerUrl) : Boolean(autoApply);
  let copy = await bindProjectSession(id, { acceptDesktop: Boolean(autoApply) });
  let read = await bindProject(copy.folder,copy.paths);
  const initial = await read({preflight:true});
  const {name,stage,duration,trackCount,clipCount,assets} = await callProjectTool(async () => initial,'get_project_summary');
  const info = {name,stage,duration,trackCount,clipCount,existing,pickerUrl,previews,autoApply:Boolean(autoApply),
    videoCount:assets.filter(asset => asset.kind === 'video').length,
    audioCount:assets.filter(asset => asset.kind === 'audio').length};
  let importing=false, inbox, local, expiry, kfAbort=null, previewAbort=null;
  let localUrl = '';
  let preview = { running:false, outDir:'', file:'', name:'', frameCount:0, note:'', error:'' };
  let ngrokTask = { running:false, phase:'', received:0, total:null, percent:null, error:'', ok:false };
  let ngrokCredential = { phase: 'idle' };
  let ngrokDomain = savedNgrokDomain();
  let saveTask = { running:false, done:false, error:'', result:null };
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
  async function ensureIsolatedStudio() {
    let st = await inspectStudio(copy.paths);
    if (!st.running) {
      await runFile(runtimes().node ?? process.execPath, [join(WORKBENCH_ROOT, 'src/launcher.mjs'), 'start', '--no-open'],
        { env: { ...process.env, OPENFILM_WORKBENCH_DATA: copy.paths.data }, windowsHide: true, timeout: 60000 });
      st = await inspectStudio(copy.paths);
      if (!st.running) throw Error('副本工作台启动失败。');
      onOwnerChange?.(st.run);
    }
    copy.acceptDesktopChanges();
    const rebound = await bindProjectSession(id);
    if (rebound.projectId !== copy.projectId) throw Error('副本身份或连接已变化。');
    copy = rebound;
    read = await bindProject(copy.folder, copy.paths);
    return copy;
  }
  const verifiedRead=async()=>{
    copy.verifyInputs();
    const project=await read();
    copy.verifyInputs();
    return project;
  };
  async function finishLocal() {
    clearTimeout(expiry);
    if (inbox) await inbox.close();
    inbox=undefined;
    if (local) Object.assign(local,{active:false,phase:'closed'});
  }
  async function pastePlan(text) {
    if (typeof text!=='string'||!text.trim()) throw Error('请粘贴 Gemini 输出的完整 JSON。');
    importing=true;
    try {
      const check=await callProjectTool(verifiedRead,'validate_plan',{plan:text});
      if(!check.ok) throw Error('未通过预检。'+check.errors.join(' '));
      const status={run:randomUUID(),active:true,offline:true,phase:'local_review',calls:{},reviewStage:null};
      inbox=await startEditorReview({fixture:copy,readProject:verifiedRead,creative:true,onChange:stage=>{
        status.reviewStage=stage;
        if(['discarded','applied','failed','stale'].includes(stage)) {
          clearTimeout(expiry);
          expiry=setTimeout(()=>void finishLocal(),3200);
        }
      }});
      const result=await inbox.submit(text);
      if(result.status!=='pending_local_review') throw Error('方案未进入待审，请核对工程版本。');
      local=status;
      expiry=setTimeout(()=>void finishLocal(),2*60*60_000);
    } catch(error) {
      await finishLocal();
      throw error;
    } finally {importing=false;}
  }
  const tunnel = process.env.OPENFILM_TUNNEL || 'ngrok';
  function tunnelArgs() {
    if (tunnel === 'cloudflared') return ['--cloudflared',verifiedCloudflared()];
    if (tunnel !== 'ngrok') throw Error('不支持的隧道配置。');
    if (!worker) checkAgent();
    return ['--ngrok'];
  }
  const inner=controller(()=>{
    const args=['--assistant','--copy',id,'--creative','--review',...tunnelArgs(),existing?'--existing':'--fresh'];
    if (info.previews) args.push('--previews');
    if (info.continuous) args.push('--remember');
    if (info.autoApply) args.push('--auto-apply');
    if (worker) return worker(args);
    if (!existsSync(oidcRuntimeEntry())) throw Error('缺少 OAuth 运行依赖。请使用完整发布包，或运行首次配置脚本。');
    return fork(join(WORKBENCH_ROOT,'src/mcp-oidc-cli.mjs'),args,{
      cwd:WORKBENCH_ROOT,windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],
      env: { ...process.env, OPENFILM_LOCAL_APPROVAL_URL: localUrl, ...(ngrokDomain ? { OPENFILM_NGROK_DOMAIN: ngrokDomain } : {}) },
    });
  },()=>{},{project:true,hasGrants:()=>!!pickerUrl && hasWorkbenchGrant(), forgetGrants:forgetWorkbenchGrant});
  function snapshot() {
    const state = {...inner.snapshot(),...local,info,
      keyframes:{...keyframes,options:{...keyframes.options},files:[...keyframes.files]},
      preview:{...preview},
      ngrok:{...ngrokSetupStatus(),task:{...ngrokTask},credential:{...ngrokCredential}},
      ngrokDomain,
      saveProject:{...saveTask,result:saveTask.result?{...saveTask.result}:null}};
    state.canReconnect = !!pickerUrl && !state.active && state.phase === 'closed' &&
      (!state.reviewStage || ['discarded','pending'].includes(state.reviewStage) || (info.continuous && state.reviewStage==='applied') || info.autoApply);
    return state;
  }
  return {
    snapshot,
    tunnelReady() {
      try { tunnelArgs(); return true; } catch { return false; }
    },
    setLocalUrl(url) { localUrl = url; },
    async command({action,value,run,...extra}) {
      if(importing) throw Error('正在校验方案，请稍候。');
      if (action === 'exportKeyframes') {
        if (keyframes.running) throw Error('正在生成关键帧与音频，请稍候。');
        const opts = normalizeKeyframeOptions(value);
        const shouldOpen = value?.openFolder !== false;
        // In Desktop-exclusive mode the child MCP process stops the isolated
        // Studio and may import library audio after this controller started.
        // Reload the manifest from disk and rebind directly to the live Desktop
        // project so keyframes always see the current on-disk asset list.
        copy.reloadInputs();
        let latest;
        if (info.autoApply) {
          copy.acceptDesktopChanges();
          const readDesktop = await bindDesktopProject(copy.folder, {
            paths: copy.paths,
            projectId: copy.projectId,
          });
          latest = await readDesktop();
        } else {
          copy.verifyInputs();
          latest = await read();
        }
        const sum = await callProjectTool(async () => latest, 'get_project_summary');
        const candidates = sum.assets.filter((a) => !isBuiltinShortAudio(a));
        const hasTarget = opts.audioMode === 'audio_only'
          ? candidates.some((a) => a.kind === 'video' || a.kind === 'audio')
          : candidates.some((a) => a.kind === 'video') || (['waveform', 'waveform_bgm', 'waveform_all'].includes(opts.audioMode) && candidates.some((a) => a.kind === 'audio'));
        if (!hasTarget) {
          throw Error(opts.audioMode === 'audio_only' ? '当前工程中没有可提取的音视频素材。' : '当前工程中没有可抽帧的视频素材。');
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
            keyframes.error = /^[\u4e00-\u9fff]/.test(err?.message ?? '')
              ? err.message
              : '生成关键帧或音频失败，请检查素材文件。';
          }
        })();
        return;
      }
      if (action === 'openKeyframesDir') {
        if (!keyframes.outDir) throw Error('请先生成关键帧或音频。');
        const dir = assertInsideWorkbench({ data: copy.folder }, keyframes.outDir);
        const res = openFolder(dir);
        if (!res?.ok) throw Error('未能打开导出文件夹，请复制路径手动打开。');
        return;
      }
      if (action === 'exportPreviewSheet') {
        if (preview.running) throw Error('正在导出当前成片画面拼图，请稍候。');
        copy.reloadInputs();
        if (info.autoApply) copy.acceptDesktopChanges();
        else copy.verifyInputs();
        const count = Math.min(24, Math.max(1, Math.round(Number(value?.count) || 12)));
        const shouldOpen = value?.openFolder !== false;
        const ctrl = new AbortController();
        previewAbort = ctrl;
        preview = { running: true, outDir: '', file: '', name: '', frameCount: 0, note: '', error: '' };
        void (async () => {
          try {
            const res = await generatePreviewSheet(copy.folder, { data: copy.paths.data, count, signal: ctrl.signal });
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
            preview.error = /^[\u4e00-\u9fff]/.test(err?.message ?? '')
              ? err.message
              : '导出当前成片画面拼图失败，请检查时间线和素材。';
          }
        })();
        return;
      }
      if (action === 'openPreviewDir') {
        if (!preview.outDir) throw Error('请先导出当前成片画面拼图。');
        const dir = assertInsideWorkbench({ data: copy.folder }, preview.outDir);
        const res = openFolder(dir);
        if (!res?.ok) throw Error('未能打开导出文件夹，请复制路径手动打开。');
        return;
      }
      if (action === 'saveAsProject') {
        if (saveTask.running) throw Error('正在另存为正式工程，请稍候。');
        const name = typeof value === 'string' ? value : value?.name;
        saveTask = { running: true, done: false, error: '', result: null };
        void (async () => {
          try {
            const res = await saveCopyAsProject({ copyId: id, library: projectLibrary, ...(name ? { name } : {}) });
            saveTask = { running: false, done: true, error: '', result: res };
          } catch (err) {
            saveTask = {
              running: false,
              done: false,
              error: /^[\u4e00-\u9fff]/.test(err?.message ?? '')
                ? err.message
                : '另存为正式工程失败，请检查工程库与磁盘空间。',
              result: null,
            };
          }
        })();
        return;
      }
      if (action === 'downloadNgrok') {
        if (ngrokTask.running) throw Error('正在下载并校验 ngrok，请稍候。');
        if (ngrokCredential.phase === 'awaiting_user') throw Error('请先完成或关闭本机安全输入框。');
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
              : { running: false, phase: 'error', received: 0, total: null, percent: null, error: res.error || '下载或校验 ngrok 失败。', ok: false };
          } catch (err) {
            ngrokTask = {
              running: false,
              phase: 'error',
              received: 0,
              total: null,
              percent: null,
              error: /^[\u4e00-\u9fff]/.test(err?.message ?? '')
                ? err.message
                : '下载或校验 ngrok 失败，请检查网络后重试。',
              ok: false,
            };
          }
        })();
        return;
      }
      if (action === 'importSystemNgrokToken') {
        if (value !== undefined || run !== undefined || Object.keys(extra).length) throw Error('导入操作无需参数。');
        if (ngrokCredential.phase === 'awaiting_user') throw Error('请先完成或关闭本机安全输入框。');
        if (ngrokSetupStatus().credentialReady) return;
        const result = importSystemNgrokToken();
        ngrokCredential = result.ok ? { phase: 'saved' } : { phase: 'error', error: result.error };
        return;
      }
      if (action === 'configureNgrokToken') {
        if (value !== undefined || run !== undefined || Object.keys(extra).length) {
          throw Error('请在本机安全输入框中输入 Authtoken。');
        }
        if (ngrokTask.running) throw Error('正在下载并校验 ngrok，请稍候。');
        if (ngrokCredential.phase === 'awaiting_user') return;
        ngrokCredential = { phase: 'awaiting_user' };
        void (async () => {
          try {
            const result = await openCredentialDialog();
            ngrokCredential = result.ok ? { phase: 'saved' }
              : result.code === 'cancelled' ? { phase: 'cancelled' }
              : { phase: 'error', error: result.error };
          } catch {
            ngrokCredential = { phase: 'error', error: '无法打开本机安全输入框。' };
          }
        })();
        return;
      }
      if (action === 'openNgrokDashboard') {
        // The Agent may open the official page, but never signs in or reads
        // the user's password or Authtoken.
        const opened = await openBrowser('https://dashboard.ngrok.com/get-started/your-authtoken');
        if (!opened?.ok) throw Error('无法打开 ngrok 官方控制台，请手动打开 https://dashboard.ngrok.com/get-started/your-authtoken。');
        return;
      }
      if (action === 'saveNgrokDomain') {
        ngrokDomain = saveNgrokDomain(value);
        return;
      }
      if (action === 'forgetNgrokToken') {
        if (ngrokCredential.phase === 'awaiting_user') throw Error('请先完成或关闭本机安全输入框。');
        const res = forgetNgrokAuthtoken();
        if (!res.ok) throw Error(res.error || '删除 ngrok Authtoken 失败。');
        ngrokCredential = { phase: 'idle' };
        return;
      }
      if (action === 'quitWorkbench') {
        if (!onQuit) throw Error('当前页面不支持退出工作台。');
        onQuit();
        return;
      }
      if(local) {
        if(run!==local.run || !local.active) throw Error('本机待审已结束。');
        if(action==='stop') return finishLocal();
        if(action==='openEditor') return openBrowser(copy.editorUrl);
        throw Error('本机已有待审方案。');
      }
      if(action==='pastePlan') {
        if (pickerUrl) throw Error('本次工程只接收 Gemini 的 MCP 提交。');
        const s=inner.snapshot();
        if(s.active || run!==s.run || (s.run && s.phase!=='closed') || s.reviewStage==='applied')
          throw Error('请先结束公网连接并核对副本。');
        return pastePlan(value);
      }
      if (action==='forget' && pickerUrl) {
        inner.command({action,run});
        info.continuous=false;
        return;
      }
      if (action==='connect') {
        if (ngrokCredential.phase === 'awaiting_user') throw Error('请先完成或关闭本机安全输入框。');
        const state = snapshot();
        if (run!==state.run || (state.run && !state.canReconnect))
          throw Error('本次连接已使用。');
        const wantAutoApply = typeof value?.autoApply === 'boolean' ? value.autoApply : info.autoApply;
        if (state.run || state.forgotten) {
          copy.reloadInputs();
          copy.acceptDesktopChanges();
          if (!wantAutoApply) {
            const fresh = await ensureIsolatedStudio();
            if (fresh.projectId!==copy.projectId || snapshot().run!==run || snapshot().active)
              throw Error('副本身份或连接已变化。');
          }
        } else copy.verifyInputs();
        info.continuous = !!pickerUrl && value?.continuous === true;
        info.autoApply = wantAutoApply;
        if (pickerUrl && typeof value?.previews === 'boolean') info.previews = value.previews;
        return inner.command({action:'startCreative',provider:tunnel==='cloudflared'?'cloudflare':'ngrok',fresh:!existing && tunnel==='ngrok',remember:info.continuous,run});
      }
      if (action === 'openDesktop' && info.autoApply && !inner.snapshot().active) {
        await openCopyInDesktop(copy);
        return;
      }
      if (!['stop','openEditor','openDesktop','undoLast','redirect','approve','approvePending'].includes(action)) throw Error('本页仅用于已选副本。');
      return inner.command({action,value,run});
    },
    async close(){ kfAbort?.abort(); previewAbort?.abort(); await finishLocal(); await inner.close(); },
  };
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const control=await projectController(process.argv[2],undefined,!process.argv.includes('--fresh'),{
    onQuit: () => setTimeout(() => void close(), 80),
  });
  const app=await serve(control,0,true);
  let closing;
  const close = () => {
    closing ??= app.close().catch(() => {
      console.error('本机助手未能正常退出。');
      process.exitCode = 1;
    });
    return closing;
  };
  console.log('单次工程助手 '+app.url);
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>void close());
  if (!process.argv.includes('--no-open')) await openBrowser(app.url);
}
