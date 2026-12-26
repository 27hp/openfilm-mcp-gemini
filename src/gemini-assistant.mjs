import { WorkbenchError, errorDetails } from './i18n/errors.mjs';
import { normalizeLocale, t } from './i18n/index.mjs';
import { resolveLocale, setLocale, withLocale } from './i18n/node.mjs';
import { verifiedCloudflared } from './cloudflared.mjs';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKBENCH_ROOT, isSupportedHostPlatform, oidcRuntimeEntry, readOpenfilmVersion, SUPPORTED_OPENFILM_VERSIONS, runtimes } from './config.mjs';
import { AUTH_FAILURES, REGISTER_REASONS, geminiRedirect } from './mcp-oidc.mjs';
import { createRunStatus } from './mcp-oidc-console.mjs';
import { trailerOps } from './trailer-check.mjs';
import { openBrowser } from './browser.mjs';
import { checkAgent, hasNgrok } from './ngrok.mjs';
import { canResume, forgetGrants, hasGrants } from './remember-grant.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
const tools = ['get_project_summary', 'get_timeline', 'validate_plan'];
const optionalTools = ['get_visual_preview'];
const port = 47839;
const empty = () => ({ phase: 'idle', calls: Object.fromEntries(tools.map(t => [t, 'waiting'])),
  token: false, catalog: false, authenticatedList: false, denied: 0 });
function launch(reviewMode = false, trailerMode = false, creativeMode = false, provider = 'cloudflare', fresh = false, remember = false) {
  if (!SUPPORTED_OPENFILM_VERSIONS.includes(readOpenfilmVersion()) || !runtimes().ffmpegDir)
    throw new WorkbenchError('OPENFILM_FFMPEG_REQUIRED');
  if (!existsSync(oidcRuntimeEntry()))
    throw new WorkbenchError('OIDC_PROVIDER_MISSING');
  if (provider === 'ngrok') checkAgent();
  const exe = provider === 'ngrok' ? null : verifiedCloudflared();
  return fork(join(WORKBENCH_ROOT, 'src/mcp-oidc-cli.mjs'),
    ['--assistant', '--fixture', ...(reviewMode ? ['--review'] : []), ...(trailerMode ? ['--trailer'] : []), ...(creativeMode ? ['--creative'] : []),
      ...(remember ? ['--remember'] : []), ...(provider === 'ngrok' ? ['--ngrok', ...(fresh ? ['--fresh'] : [])] : ['--cloudflared', exe])],
    { cwd: WORKBENCH_ROOT, windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'], execArgv: [] });
}

export function trackEvent(s, e) {
  // In-memory only. Keep the most recent HTTP status per known stage, never
  // the request, the raw event, or a client-supplied string.
  if (['discovery','register','authorize','interaction','resume','token','mcp'].includes(e.stage) &&
      Number.isInteger(e.status) && e.status >= 100 && e.status <= 599) {
    const http = s.http ??= {};
    http[e.stage] = e.status;
    if (e.stage === 'register') {
      delete s.registerReason;
      if (e.status >= 400 && REGISTER_REASONS.includes(e.reason)) {
        s.registerReason = e.reason;
      }
    }
    if (e.stage === 'authorize') {
      delete s.authFailure;
      if ((e.status === 400 || e.status === 409) && AUTH_FAILURES.includes(e.authFailure)) {
        s.authFailure = e.authFailure;
      }
    }
    if (e.stage === 'mcp' && e.bearerPresent === true) http.authenticatedRequest = e.status;
  }
  if ((e.stage === 'token' && e.status === 400) ||
      (e.stage === 'mcp' && e.bearerPresent === true && e.status === 401)) s.token = false;
  if ((e.stage === 'token' && e.status === 200) ||
      (['tools/list','tools/call'].includes(e.method) && e.outcome === 'ok')) s.token = true;
  if (e.method === 'tools/list' && ['catalog_only','ok'].includes(e.outcome)) {
    s.catalog = true;
    if (e.outcome === 'ok') s.authenticatedList = true;
  }
  if (e.method !== 'tools/call') return;
  if (e.outcome === 'authorization_required') s.denied++;
  if ((Object.hasOwn(s.calls, e.tool) || optionalTools.includes(e.tool)) && ['ok','rejected','error'].includes(e.outcome)) {
    s.calls[e.tool] = e.outcome;
    if (Object.hasOwn(s.calls, 'submit_plan')) {
      if (e.tool === 'validate_plan' && e.outcome === 'ok') s.awaitingSubmit = true;
      else if (e.tool === 'submit_plan') s.awaitingSubmit = false;
    }
  }
}

export function controller(spawnWorker = launch, save = () => {}, storage = {forgetGrants,hasGrants}) {
  let state = empty(), child, exited;
  const send = msg => child?.connected && child.send(msg, () => {});
  function persist() {
    const { phase, calls, token, catalog, authenticatedList, denied, reason, run, reviewMode, reviewStage, trailerMode, creativeMode, correction } = state;
    try { save({ phase, calls, token, catalog, authenticatedList, denied, reason, run, reviewMode, reviewStage, trailerMode, creativeMode, correction, at: new Date().toISOString() }); }
    catch { state.saveFailed = true; }
  }
  function receive(msg) {
    if (msg.type === 'status') {
      if (state.phase === 'closing' && !['closing','closed','cleanup_failed'].includes(msg.phase)) return;
      state.phase = msg.phase;
      if (msg.reused) state.reused = true;
      if (msg.resumed) state.resumed = state.token = true;
      if (msg.autoRegistered) state.autoRegistered = true;
      if (msg.mcpUrl) Object.assign(state, { url: msg.mcpUrl, expires: msg.expiresAt ? Date.parse(msg.expiresAt) : null });
      if (msg.reason) state.reason = msg.reason;
      if (['closed','cleanup_failed','local_review'].includes(state.phase)) {
        delete state.url;
        delete state.expires;
        delete state.pending;
        delete state.awaitingSubmit;
        delete state.autoRegistered;
      }
      if (state.phase === 'local_review' && Number.isSafeInteger(msg.reviewExpires)) state.expires = msg.reviewExpires;
    } else if (msg.type === 'workbenchMissing') {
      state.problem = '请先双击「scripts/dev/启动 Gemini 工作台.cmd」，再连接。';
    } else if (msg.type === 'cacheFailed') {
      state.cacheFailed = true;
    } else if (msg.type === 'tunnelError') {
      state.problem = msg.code === 'ERR_NGROK_334'
        ? '当前 ngrok 地址已被占用。请在本机或其他设备上断开使用该地址的工作台连接，或停止对应的 ngrok 隧道，再点击“立即重新连接”。无需重置 Authtoken。' + ' ERR_NGROK_334'
        : '固定地址连接失败，请检查 ngrok 登录凭据和网络。' +
          (/^ERR_NGROK_\d{1,8}$/.test(msg.code) ? ' ' + msg.code : '');
    } else if (msg.type === 'event') {
      trackEvent(state, msg.event);
    } else if (msg.type === 'correction' && state.trailerMode) {
      state.correction = msg.stage;
    } else if (msg.type === 'review' && state.reviewMode) {
      state.reviewStage = msg.stage;
    } else if (msg.type === 'previews') {
      state.previewCount = msg.count;
    } else if (msg.type === 'autoApply') {
      state.autoApply = {
        appliedCount: Number.isSafeInteger(msg.appliedCount) && msg.appliedCount >= 0 ? msg.appliedCount : 0,
        appliedRev: typeof msg.appliedRev === 'string' && /^[a-f0-9]{16}$/.test(msg.appliedRev) ? msg.appliedRev : null,
        desktopPushed: Boolean(msg.desktopPushed),
        desktopVisible: Boolean(msg.desktopVisible),
        summary: typeof msg.summary === 'string' ? msg.summary.slice(0, 200) : '',
        canUndo: Boolean(msg.canUndo),
      };
    } else if (msg.type === 'desktop') {
      state.desktopFailed = !msg.ok;
      if (state.autoApply && msg.ok) {
        state.autoApply.desktopPushed = true;
        state.autoApply.desktopVisible = Boolean(msg.visible);
      }
    } else if (msg.type === 'undo') {
      state.undoFailed = !msg.ok;
      if (!msg.ok && typeof msg.error === 'string' && /^[\u4e00-\u9fff]/.test(msg.error)) {
        state.problem = msg.error;
      }
    } else if (msg.type === 'editor') {
      state.editorFailed = !msg.ok;
    } else if (msg.type === 'pending') {
      state.token = false;
      state.pending = msg.expiresAt;
      state.approval = null;
    } else if (msg.type === 'approval') {
      state.approval = msg.result;
      if (['approved','duplicate'].includes(msg.result)) delete state.pending;
    }
    persist();
  }
  function stop() {
    if (!child || ['closing','closed','cleanup_failed'].includes(state.phase)) return;
    state.phase = 'closing';
    send({ type: 'stop' });
  }
  function command({ action, value, run, provider = 'cloudflare', fresh = false, remember = false }) {
    if (action === 'forget') {
      if (child || run !== state.run) throw new WorkbenchError('DISCONNECT_AND_REFRESH');
      storage.forgetGrants();
      state = { ...empty(), forgotten:true };
      persist();
      return;
    }
    if (['start','startReview','startTrailer','startCreative'].includes(action)) {
      if (child || run !== state.run) throw new WorkbenchError('RUN_BUSY_OR_STALE');
      const creativeMode = action === 'startCreative';
      const trailerMode = creativeMode || action === 'startTrailer';
      const reviewMode = action !== 'start';
      if (!['cloudflare','ngrok'].includes(provider) || typeof fresh !== 'boolean' || (fresh && provider !== 'ngrok'))
        throw new WorkbenchError('CONNECTION_METHOD_REQUIRED');
      if (typeof remember !== 'boolean' || (remember && !(creativeMode && (provider === 'ngrok' || storage.project))))
        throw new WorkbenchError('TRAILER_GRANT_FIXED_URL_REQUIRED');
      const worker = spawnWorker(reviewMode, trailerMode, creativeMode, provider, fresh, remember);
      child = worker;
      state = { ...empty(), reviewMode, trailerMode, creativeMode, provider, remember, phase: 'starting', run: randomBytes(8).toString('hex') };
      if (reviewMode) state.calls.submit_plan = 'waiting';
      persist();
      exited = new Promise(resolve => {
        worker.on('message', receive);
        worker.once('error', () => { state.problem = '启动联调进程失败。'; });
        worker.once('close', () => {
          delete state.pending;
          delete state.url;
          delete state.expires;
          delete state.awaitingSubmit;
          if (state.phase !== 'closed' && state.phase !== 'cleanup_failed') state.phase = 'interrupted';
          if (state.reason === 'error' || state.reason === 'tunnel_exit') state.problem ??= '启动失败或隧道中断，请检查网络和依赖后重试。';
          child = undefined;
          persist();
          resolve();
        });
      });
      return;
    }
    if (!child || !run || run !== state.run) throw new WorkbenchError('RUN_ENDED_OR_CHANGED');
    if (action === 'stop') return stop();
    if (['openEditor','openDesktop','undoLast'].includes(action) && state.reviewMode && ['oauth_ready','local_review'].includes(state.phase)) {
      send({ type: action });
      return;
    }
    if (action === 'approvePending' && state.phase === 'oauth_ready' && state.pending && state.approval !== 'checking') {
      state.approval = 'checking';
      send({ value: 'approve-pending' });
      return;
    }
    if (typeof value !== 'string') throw new WorkbenchError('INPUT_REQUIRED');
    if (action === 'redirect' && state.phase === 'awaiting_redirect') {
      let uri;
      try { uri = geminiRedirect(value.trim()); } catch { throw new WorkbenchError('GEMINI_REDIRECT_REQUIRED'); }
      state.phase = 'activating';
      send({ value: uri });
      return;
    }
    if (action === 'approve' && state.phase === 'oauth_ready' && state.pending && state.approval !== 'checking') {
      const code = value.trim().match(/^(?:核对编号\s*)?([0-9a-f]{16})$/)?.[1];
      if (!code) throw new WorkbenchError('APPROVAL_CODE_REQUIRED');
      state.approval = 'checking';
      send({ value: 'approve ' + code });
      return;
    }
    throw new WorkbenchError('STEP_NOT_READY');
  }
  return { command, snapshot: () => ({ ...state, ngrokReady:hasNgrok(), stored:isSupportedHostPlatform() && storage.hasGrants(), active: !!child }), async close() { stop(); await exited; } };
}

const GUIDE_ASSET_RE = /^\/guide\/([a-z0-9-]+\.(?:webp|png))$/;

export async function serve(control, listenPort = port, projectPage = false, { settingsDir } = {}) {
  const key = randomBytes(24).toString('hex');
  const dir = join(WORKBENCH_ROOT, 'src');
  const base = projectPage === 'picker' ? 'city-cut' : projectPage ? 'project-assistant' : 'gemini-assistant';
  const files = new Map([['/', ['text/html', readFileSync(join(dir, base+'.html'), 'utf8').replace('__KEY__', key).replace('__TRAILER_OPS__', JSON.stringify(trailerOps(9)))]],
    ['/app.js', ['text/javascript', readFileSync(join(dir, base+'.js'))]],
    ['/app.css', ['text/css', readFileSync(join(dir, 'gemini-assistant.css'))]],
    ['/i18n.js', ['text/javascript', readFileSync(join(dir, 'i18n/index.mjs'))]],
    ['/locales/en.mjs', ['text/javascript', readFileSync(join(dir, 'i18n/locales/en.mjs'))]],
    ['/locales/zh-CN.mjs', ['text/javascript', readFileSync(join(dir, 'i18n/locales/zh-CN.mjs'))]]]);
  let host;
  const server = createServer({ requestTimeout: 6000, headersTimeout: 4000 }, async (req,res) => {
    res.setHeader('cache-control','no-store');
    res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
    res.setHeader('referrer-policy','no-referrer');
    res.setHeader('x-content-type-options','nosniff');
    const reply = (code, obj) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(obj));
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) return reply(403, {});
    const locale = resolveLocale({ acceptLanguage: req.headers['accept-language'], settingsDir });
    const guideMatch = req.method === 'GET' && typeof req.url === 'string' ? GUIDE_ASSET_RE.exec(req.url) : null;
    if (guideMatch) {
      const filename = guideMatch[1];
      const assetPath = join(dir, 'guide-assets', filename);
      try {
        if (!lstatSync(assetPath, { throwIfNoEntry: false })?.isFile()) return reply(404, {});
        const body = readFileSync(assetPath);
        const contentType = filename.endsWith('.webp') ? 'image/webp' : 'image/png';
        return res.writeHead(200, {
          'content-type': contentType,
          'cache-control': 'public, max-age=3600',
        }).end(body);
      } catch {
        return reply(404, {});
      }
    }
    const file = files.get(req.url);
    if (file && req.method === 'GET') {
      if (req.url === '/i18n.js') {
        res.setHeader('vary', 'Sec-Fetch-Mode');
        // Plain script tags load the same ESM API asynchronously via a same-origin import.
        if (req.headers['sec-fetch-mode'] === 'no-cors') {
          return res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
            .end("globalThis.openfilmI18n = import('/i18n.js');");
        }
      }
      const content = req.url === '/' ? file[1].replace(/<html lang="[^"]+">/, `<html lang="${locale}">`) : file[1];
      return res.writeHead(200, { 'content-type': file[0] + '; charset=utf-8' }).end(content);
    }
    function status(activeLocale) {
      const state = withLocale(activeLocale, () => control.snapshot());
      if (state.error instanceof WorkbenchError) return { ...state, ...errorDetails(state.error, activeLocale), locale: activeLocale };
      if (state.errorCode) return { ...state, error: t(state.errorCode, state.errorParams, activeLocale), locale: activeLocale };
      return { ...state, locale: activeLocale };
    }
    const isStatus = req.method === 'GET' && req.url === '/status';
    const isControl = req.method === 'POST' && req.url === '/control';
    if (!isStatus && !isControl) return reply(404, {});
    if (req.headers['x-local-key'] !== key) return reply(403, {});
    if (isStatus) return reply(200, status(locale));

    if (req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json') return reply(403, {});
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > (projectPage ? 256*1024 : 2048)) return reply(413, errorDetails(new WorkbenchError('REQUEST_TOO_LARGE', {}, locale), locale));
      }
      let command;
      try { command = JSON.parse(raw); } catch { return reply(400, {}); }
      if (!command || typeof command.action !== 'string') return reply(400, {});
      if(raw.length>2048 && command.action!=='pastePlan') return reply(413,{});
      try {
        if (command.action === 'setLocale') {
          const value = normalizeLocale(command.value);
          if (!value) throw new WorkbenchError('LOCALE_UNSUPPORTED', {}, locale);
          let saved;
          try { saved = setLocale(value, { settingsDir }); }
          catch { throw new WorkbenchError('LOCALE_SAVE_FAILED', {}, locale); }
          return reply(200, status(saved));
        }
        await withLocale(locale, () => control.command(command));
      } catch (err) { return reply(409, errorDetails(err, locale)); }
      return reply(200, status(locale));
    } catch { if (!res.headersSent) return reply(400, {}); }
  });
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(listenPort,'127.0.0.1',resolve); });
  host = '127.0.0.1:' + server.address().port;
  const url = 'http://' + host;
  control.setLocalUrl?.(url);
  return { url, async close() { server.close(); server.closeAllConnections(); await control.close(); } };
}

export async function resumeConnection(url, page) {
  const key = page.match(/name="local-key" content="([a-f0-9]{48})"/)?.[1];
  if (!key || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new WorkbenchError('LOCAL_ASSISTANT_NOT_FOUND');
  const request = async command => {
    const res = await fetch(url+(command?'/control':'/status'),{
      method:command?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(4000),
      headers:{'x-local-key':key,origin:url,'content-type':'application/json'},
      body:command && JSON.stringify(command),
    });
    if (!res.ok) throw new WorkbenchError('AUTO_CONNECT_FAILED');
    return res.json();
  };
  const state = await request();
  if (!state.active) await request({action:'startCreative',provider:'ngrok',remember:true,run:state.run});
}

async function present(url, page) {
  if (process.argv.includes('--no-open')) return;
  const connect = process.argv.includes('--connect');
  if (connect && hasNgrok() && canResume()) {
    try { await resumeConnection(url,page ?? await (await fetch(url,{redirect:'error'})).text()); }
    catch { console.log('请在本机助手中点击连接。'); }
  }
  await openBrowser(url+(connect?'#connect':''));
}

async function launchAssistant(listenPort) {
  const save = createRunStatus(join(temp, 'gemini-assistant-status.json'));
  const control = controller(launch, save);
  try {
    const app = await serve(control, listenPort);
    console.log('Gemini 联调助手  ' + app.url + '\n在助手中可断开连接。按 Ctrl+C 停止助手。');
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => void app.close());
    await present(app.url);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      const url = 'http://127.0.0.1:' + listenPort;
      const page = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1800) }).then(r => r.text()).catch(() => '');
      if (page.includes('<title>Gemini 联调助手 · OpenFilm</title>')) {
        if (!page.includes('id="remember"') && listenPort < port + 3) {
          console.log('检测到旧版助手，保留旧窗口并使用相邻端口。');
          return launchAssistant(listenPort + 1);
        }
        console.log('联调助手已在运行。' + url);
        await present(url,page);
      } else { console.error('本机端口 ' + listenPort + ' 被其他程序占用。'); process.exitCode = 1; }
    } else { console.error('无法启动本机联调助手，请检查文件和本机权限。'); process.exitCode = 1; }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await launchAssistant(port);
}
