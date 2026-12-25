import { handleCors } from './mcp-cors.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { verifiedCloudflared } from './cloudflared.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { t } from './i18n/index.mjs';
import { resolveLocale } from './i18n/node.mjs';
import { assertInsideWorkbench, WORKBENCH_ROOT, dataPaths } from './config.mjs';
import { inspectStudio } from './studio.mjs';
import { forgetGrants } from './remember-grant.mjs';
import { projectBinding, workbenchBinding, workbenchGrantDir, legacyProjectGrantDirs, canResumeWorkbenchGrant, saveLastProject } from './project-grant.mjs';
import { replyProjectGatewayReady } from './mcp-local.mjs';
import { activateLocalOidc, diagnoseProjectRedirectHint, geminiRedirect, projectRedirectHint, loadOidcProvider, readRegistrationRequest, replyDynamicRegistration, startLocalOidcGate } from './mcp-oidc.mjs';
import { mcpReadScope, mcpReviewScope, projectReviewScope, projectEndpoint, sessionWindowMs } from './mcp-oauth.mjs';
import { sampleVideos } from './city-draft.mjs';
import { bindInPlaceSession } from './in-place-session.mjs';
import { bindProjectSession } from './project-copy.mjs';
import { createAutoApplier, prepareAutoApplyProject } from './auto-apply.mjs';
import { bindProject } from './mcp-project.mjs';
import { startEditorReview } from './editor-review.mjs';
import { openBrowser } from './browser.mjs';
import { bindOidcProject } from './mcp-oidc-binding.mjs';
import { approvalFeedback, createOperatorConsole, createRunStatus } from './mcp-oidc-console.mjs';
import { createCreativeCheck, createTrailerCheck } from './trailer-check.mjs';
import { startNgrok, waitForNgrok, redirectCache } from './ngrok.mjs';
import { startLiveFixture, startTrailerFixture } from '../tests/mcp-live-fixture.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
let gate;
let session;
let tunnel;
let terminal;
let configPath;
let expires;
let stopping;
let fixture;
let review;
let restoreTimer;
let watchdog;
let localOnly=false;
let detachTimer;
let status = () => {};
// Only the local helper's inherited IPC channel accepts operator commands.
const assistant = process.argv.includes('--assistant') && typeof process.send === 'function';
function report(message) {
  if (assistant && process.connected) process.send(message, () => {});
}
let onInput;
let cancelled = false;
const preparation = new AbortController();
if (assistant) {
  const cancel = () => {
    cancelled = true;
    preparation.abort();
    if (terminal || tunnel) void close();
  };
  process.once('disconnect', cancel);
  process.on('message', (msg) => {
    if (msg?.type === 'stop') return cancel();
    if (msg?.type === 'openEditor' && review && !stopping) {
      if (fixture?.editorUrl) {
        void openBrowser(fixture.editorUrl).then(({ok}) => report({type:'editor',ok})).catch(() => report({type:'editor',ok:false}));
      } else if (review.openDesktop) {
        void review.openDesktop().then(({ok,visible}) => report({type:'desktop',ok,visible:Boolean(visible)})).catch(() => report({type:'desktop',ok:false,visible:false}));
      }
      return;
    }
    if (msg?.type === 'openDesktop' && review?.openDesktop && !stopping) {
      void review.openDesktop().then(({ok,visible}) => report({type:'desktop',ok,visible:Boolean(visible)})).catch(() => report({type:'desktop',ok:false,visible:false}));
      return;
    }
    if (msg?.type === 'undoLast' && review?.undoLast && !stopping) {
      void review.undoLast()
        .then((res) => report({type:'undo',ok:true,restoredRev:res.restoredRev}))
        .catch((err) => report({type:'undo',ok:false,error:/^[\u4e00-\u9fff]/.test(err?.message ?? '') ? err.message : '撤销失败，请在编辑器查看版本历史。'}));
      return;
    }
    if (typeof msg?.value === 'string') onInput?.(msg.value);
  });
}
function assistantConsole() {
  return {
    next() { return new Promise(resolve => { onInput = resolve; }); },
    notify() {},
    close() { onInput?.('quit'); },
  };
}

let releasingTunnel;
function stopTunnel() {
  releasingTunnel ??= releaseTunnel().finally(() => { releasingTunnel=undefined; });
  return releasingTunnel;
}
async function releaseTunnel() {
  const child = tunnel;
  const path = configPath;
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise(resolve => child.once('exit',resolve));
    if (!child.kill()) throw Error('Tunnel could not be stopped');
    await exited;
  }
  if (path) await unlink(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  tunnel = configPath = undefined;
}

function close(reason = 'operator_exit') {
  stopping ??= Promise.resolve().then(async () => {
    clearTimeout(expires);
    preparation.abort();
    clearInterval(restoreTimer);
    clearInterval(watchdog);
    clearTimeout(detachTimer);
    gate?.close();
    terminal?.close();
    const attempt = async (action) => {
      try { await action(); } catch { process.exitCode = 1; return false; }
      return true;
    };
    await attempt(() => status({ phase: 'closing', reason }));
    const results = await Promise.all([
      attempt(stopTunnel),
      attempt(() => session?.close()),
      attempt(() => review?.close()),
    ]);
    results.push(await attempt(() => fixture?.close?.()));
    const clean = results.every(Boolean);
    if (!await attempt(() => status({ phase: clean ? 'closed' : 'cleanup_failed', closedAt: new Date().toISOString() }))) {
      console.error('无法写入本机联调关闭状态。');
    }
    if (assistant && process.connected) process.disconnect();
    if (!clean) console.error('部分联调资源未确认关闭，请检查本机测试进程。');
    else if (reason === 'timeout') console.log('联调窗口已到期并关闭。准备好后再启动新的联调。');
  });
  return stopping;
}

async function quickOrigin(executable, localUrl) {
  const file = verifiedCloudflared(executable);
  configPath = assertInsideWorkbench({ data: temp }, join(temp, `quick-${randomBytes(8).toString('hex')}.yml`));
  await writeFile(configPath, '{}\n', { flag: 'wx' });
  if (cancelled || stopping) {
    await stopTunnel();
    throw Error('cancelled');
  }
  // Own exactly this child, using a dedicated empty configuration and no account credentials.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(SystemRoot|windir|SystemDrive|HOME|USER|LOGNAME|Path|PATHEXT|ComSpec|TMP|TEMP|TMPDIR|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(name)));
  tunnel = spawn(file, ['tunnel', '--config', configPath, '--no-autoupdate', '--metrics', '127.0.0.1:0', '--url', localUrl], {
    windowsHide: true, cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const error = new Error('未取得 Cloudflare Quick Tunnel 临时域名。');
    const timer = setTimeout(() => reject(error), 30_000);
    const finish = (result) => { clearTimeout(timer); result(); };
    const output = (stream) => {
      let tail = '';
      stream.setEncoding('utf8').on('data', (chunk) => {
        tail = (tail + chunk).slice(-4096);
        const found = tail.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|\||$)/i)?.[0];
        if (found) finish(() => resolve(found));
      });
    };
    output(tunnel.stdout);
    output(tunnel.stderr);
    tunnel.once('error', () => finish(() => reject(error)));
    tunnel.once('exit', () => {
      finish(() => reject(error));
      if (!localOnly) void close('tunnel_exit');
    });
  });
}

try {
  const events = [];
  let writeWarning = false;
  let rememberRedirect;
  let rememberProject;
  function rememberCurrentProject() {
    try { saveLastProject(rememberProject); } catch { report({type:'cacheFailed'}); }
    rememberProject=undefined;
  }
  function diagnostic(event) {
    if (event.stage === 'token' && event.status === 200 && rememberRedirect) {
      try { rememberRedirect(); } catch { report({ type:'cacheFailed' }); }
      rememberRedirect = undefined;
    }
    if (rememberProject && event.stage==='token' && event.status===200) rememberCurrentProject();
    report({ type: 'event', event });
    events.push(event);
    if (events.length > 60) events.shift();
    try { status({ events }); } catch {
      if (!writeWarning) terminal?.notify('诊断记录未能写入状态文件，请查看终端事件。');
      writeWarning = true;
    }
    terminal?.notify(JSON.stringify(event));
  }
  const { values } = parseArgs({ options: {
    'project-dir': { type: 'string' },
    copy: { type: 'string' }, previews: { type: 'boolean' }, existing: { type: 'boolean' }, extended: { type: 'boolean' },
    remember: { type: 'boolean' }, 'auto-apply': { type: 'boolean' },
    assistant: { type: 'boolean' }, trailer: { type: 'boolean' }, creative: { type: 'boolean' }, review: { type: 'boolean' }, project: { type: 'string' }, redirect: { type: 'string' },
    origin: { type: 'string' }, cloudflared: { type: 'string' }, ngrok: { type: 'boolean' }, fresh: { type: 'boolean' }, fixture: { type: 'boolean' }, status: { type: 'string' },
  } });
  const projectDir = values['project-dir'];
  const projectCopy = projectDir !== undefined || values.copy !== undefined;
  const autoApply = Boolean(values['auto-apply']);
  if ((values.previews || values.existing || values.extended || autoApply) && !projectCopy) throw Error('缺少工程目录。');
  if (projectCopy) {
    if ((projectDir !== undefined && values.copy !== undefined) || !assistant || Boolean(values.ngrok) === (values.cloudflared !== undefined) || Boolean(values.fresh) === Boolean(values.existing) || !values.creative || !values.review
        || (values.remember && !values.existing) || values.trailer || values.fixture || values.project || values.redirect || values.origin || values.status)
      throw Error('仅支持单次工程绑定。');
  } else if (Boolean(values.project) === Boolean(values.fixture) || [values.origin,values.cloudflared,values.ngrok].filter(Boolean).length !== 1 || (!assistant && !process.stdin.isTTY)
      || (values.ngrok && (!values.fixture || values.redirect)) || (values.fresh && !values.ngrok)
      || (values.review && !values.fixture)
      || (values.trailer && (!values.fixture || !values.review))
      || (values.creative && !values.trailer)
      || (values.remember && !(assistant && values.ngrok && values.creative && values.review && values.fixture))
      || (values.assistant && (!assistant || !values.fixture || values.redirect || values.status))) {
    throw new Error('需要本机交互终端和合成工程。');
  }
  let presetRedirect = values.redirect ? geminiRedirect(values.redirect) : null;
  const statusPath = values.status ? assertInsideWorkbench({ data: temp }, values.status, '联调状态') : null;
  status = assistant ? fields => {
    if (fields.phase) report({ type: 'status', ...fields });
  } : createRunStatus(statusPath);
  status({ phase: 'starting' });
  let owner;
  let readProject;
  if (projectDir !== undefined) {
    const prepared = autoApply
      ? await prepareAutoApplyProject(projectDir, { lazyDesktop: true })
      : await bindInPlaceSession(projectDir, { autoApply: false });
    fixture = prepared.fixture;
    readProject = prepared.readProject;
  } else if (projectCopy && autoApply) {
    const prepared = await prepareAutoApplyProject(values.copy);
    fixture = prepared.fixture;
    readProject = prepared.readProject;
  } else if (projectCopy) {
    fixture = await bindProjectSession(values.copy);
  }
  const workbench = projectCopy ? fixture.paths : dataPaths(join(WORKBENCH_ROOT,'data'));
  const sameWorkbench = async () => {
    if (projectCopy && autoApply && fixture?.desktopMode) return true;
    const {running,run,alive} = await inspectStudio(workbench);
    if (!running || !alive.includes(run.pid)) return false;
    owner ??= run;
    return ['pid','origin','key'].every(k=>owner[k]===run[k]);
  };
  if (values.remember && !await sameWorkbench()) {
    report({type:'workbenchMissing'});
    throw Error('workbench unavailable');
  }
  await loadOidcProvider();
  if (values.fixture) fixture = await (values.trailer ? startTrailerFixture : startLiveFixture)(temp);
  const continuous = projectCopy && values.remember;
  if (continuous) {
    const targetKey = projectDir !== undefined ? fixture.folder : values.copy;
    rememberProject = {
      id: targetKey,
      ...(projectDir !== undefined ? { folder: fixture.folder, projectId: fixture.projectId } : {}),
      previews: !!values.previews,
      ...(autoApply ? { autoApply: true } : {}),
      binding: projectBinding(targetKey, fixture.projectId, !!values.previews),
    };
  }
  if (!readProject) {
    const bound = projectCopy ? await bindProject(fixture.folder,fixture.paths) : await bindOidcProject({ fixture, project: values.project });
    readProject = projectCopy ? async options => {
      fixture.verifyInputs();
      const result = await bound(options);
      fixture.verifyInputs();
      return result;
    } : bound;
  }
  const parallelPreflight = Boolean(values.ngrok && !values.previews && !values.trailer);
  let initial;
  let preflightPromise = null;
  if (parallelPreflight) {
    preflightPromise = readProject({ preflight: true });
    preflightPromise.catch(() => {});
  } else {
    ({ input: initial } = await readProject({ preflight: true }));
  }
  let previewImages = [];
  if (values.previews) {
    previewImages = await sampleVideos(fixture, initial, preparation.signal);
    report({type:'previews', count:previewImages.length});
  }
  if (cancelled) throw Error('cancelled');
  let correction;
  const readTimeline = () => readFileSync(assertInsideWorkbench({ data: fixture.folder }, join(fixture.folder, 'film.html')));
  const baseline = values.trailer ? readTimeline() : null;
  const requestedScope = projectCopy ? projectReviewScope : values.review ? mcpReviewScope : mcpReadScope;
  const endpoint = projectCopy ? projectEndpoint : '/mcp';
  const registration = projectCopy ? 'project' : 'synthetic';
  if (values.review) {
    if (projectCopy && autoApply) {
      review = createAutoApplier({
        fixture,
        readProject,
        onChange: (stage) => {
          report({ type: 'review', stage });
          if (stage === 'applied') correction?.reset();
        },
        onApplied: (payload) => {
          report({ type: 'autoApply', ...payload });
        },
      });
      correction = createCreativeCheck(review.submit);
    } else {
      const onChange = stage => {
        report({type:'review',stage});
        if (continuous) {
          if (['failed','stale'].includes(stage)) void close('review_failed');
          if (['applied','discarded'].includes(stage)) correction?.reset();
          return;
        }
        if (projectCopy && stage==='pending' && !detachTimer && !stopping) {
          // Once queued, losing the tunnel must never tear down the local inbox.
          // Keep the original public deadline even during the response grace period.
          localOnly=true;
          clearTimeout(expires);
          const reviewExpires = Date.now() + 2*60*60_000;
          expires=setTimeout(()=>void close('local_review_timeout'),2*60*60_000);
          detachTimer=setTimeout(async()=>{
            if (stopping) return;
            try {
              await session.close();
              await stopTunnel();
              if (!stopping) {
                status({phase:'local_review', reviewExpires});
              }
            } catch { await close('disconnect_failed'); }
          },Math.max(0,Math.min(2500,stopAt-Date.now())));
        }
        if (projectCopy && ['applied','discarded','failed','stale'].includes(stage)) {
          setTimeout(()=>void close('review_complete'),3200).unref();
        }
        if (values.trailer && stage === 'applied' && !restoreTimer) {
          // Track the actual file, independently of the editor success dialog.
          let changed = false;
          const check = () => {
            if (stopping) return;
            try {
              const current = readTimeline();
              if (!current.length) return;
              if (!baseline.equals(current)) changed = true;
              else if (changed) {
                clearInterval(restoreTimer);
                report({type:'review',stage:'restored'});
              }
            } catch { /* Never count an unreadable project as restored. */ }
          };
          check();
          restoreTimer = setInterval(check, 750);
        }
        if (!assistant) terminal?.notify('本机待审状态 ' + stage);
      };
      review = await startEditorReview({fixture,readProject,creative:values.creative,continuous,onChange});
      if (values.creative) correction = createCreativeCheck(review.submit);
      else if (values.trailer) correction = createTrailerCheck(initial, review.submit, stage => report({type:'correction',stage}));
    }
  }
  if (cancelled) throw new Error('cancelled');
  gate = await startLocalOidcGate();
  const stopAt = values.remember ? Infinity : Date.now() + sessionWindowMs;
  const expiresAt = values.remember ? null : new Date(stopAt).toISOString();
  if (values.remember) {
    if (!await sameWorkbench() || cancelled || stopping) throw Error('workbench closed');
    watchdog = setInterval(async () => {
      if (!stopping && !await sameWorkbench().catch(()=>false)) void close('workbench_closed');
    },2000);
  } else expires = setTimeout(() => void close('timeout'), stopAt - Date.now());
  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
  let origin;
  if (values.ngrok) {
    for (let attempt=0; ; attempt++) {
      if (cancelled || stopping) throw Error('cancelled');
      configPath = join(temp,'ngrok-runtime',randomBytes(12).toString('hex') + '.yml');
      tunnel = startNgrok(gate.url,configPath);
      let online = false;
      tunnel.once('exit', () => { if (online && !localOnly) void close('tunnel_exit'); });
      try { origin = await waitForNgrok(tunnel); }
      catch (err) {
        if (cancelled || stopping) throw err;
        if (!attempt && ['ERR_NGROK_334','ERR_NGROK_108'].includes(err.message)) {
          await stopTunnel();
          await delay(1500,undefined,{signal:preparation.signal});
          continue;
        }
        report({type:'tunnelError',code:/^ERR_NGROK_\d{1,8}$/.test(err.message) ? err.message : 'ngrok_failed'});
        throw err;
      }
      online = true;
      if (tunnel.exitCode !== null || tunnel.signalCode !== null) throw Error('ngrok stopped');
      break;
    }
    if (!values.fresh) presetRedirect = redirectCache(undefined,registration).read(origin);
  } else origin = values.origin ?? await quickOrigin(values.cloudflared, gate.url);
  if (cancelled || stopping) throw new Error('临时入口已关闭。');
  terminal = assistant ? assistantConsole() : createOperatorConsole(process.stdin, process.stdout, () => void close());
  const baseClientId = projectCopy ? 'openfilm-project' : 'openfilm-synthetic';
  let autoRegisteredRedirect = null;
  let resolveAutoRedirect;
  const autoRedirectPromise = new Promise((r) => { resolveAutoRedirect = r; });
  let resolveSessionReady;
  let rejectSessionReady;
  const sessionReadyPromise = new Promise((res, rej) => {
    resolveSessionReady = res;
    rejectSessionReady = rej;
  });
  sessionReadyPromise.catch(() => {});
  if (!presetRedirect) {
    const probes = new Map();
    const path = '/.well-known/oauth-protected-resource'+endpoint;
    gate.stage(async (req, res) => {
      const urlPath = req.url?.split('?')[0] ?? '';
      const kind = req.url === endpoint ? 'preflight_mcp'
        : urlPath === '/reg' ? 'register'
        : urlPath === '/auth' && req.method === 'GET' ? 'authorize'
        : [path, '/.well-known/oauth-protected-resource'].includes(req.url) ? 'preflight_discovery' : null;
      let registerReason;
      let authFailure;
      let dispatched = false;
      if (kind) res.once('finish', () => {
        if (dispatched) return;
        diagnostic({
          at: new Date().toISOString(),
          stage: kind,
          status: res.statusCode,
          ...(registerReason && { reason: registerReason }),
          ...(authFailure && { authFailure }),
        });
      });
      if (handleCors(req,res)) {
        if (urlPath === '/reg' && res.statusCode === 403) registerReason = 'origin';
        return;
      }
      if (Date.now() >= stopAt) return res.writeHead(403).end();
      if (projectCopy && req.method === 'GET' && req.url === '/') return replyProjectGatewayReady(res, req);
      if (urlPath === '/reg') {
        if (req.method !== 'POST' || req.url !== '/reg') {
          registerReason = 'method';
          return res.writeHead(405, { allow: 'POST' }).end();
        }
        const parsed = await readRegistrationRequest(req, baseClientId);
        if (!parsed.ok) {
          registerReason = parsed.reason;
          return replyDynamicRegistration(res, parsed.status, {
            error: parsed.error,
            ...(parsed.description ? { error_description: parsed.description } : {}),
          });
        }
        if (parsed.probe) {
          // Gemini cannot supply the redirect until this response has returned.
          probes.set(parsed.metadata.client_id,parsed.metadata);
          if (probes.size > 64) probes.delete(probes.keys().next().value);
          return replyDynamicRegistration(res,201,parsed.metadata);
        }
        if (!autoRegisteredRedirect) {
          autoRegisteredRedirect = parsed.primaryRedirectUri;
          resolveAutoRedirect(parsed.primaryRedirectUri);
        }
        let liveSession;
        try {
          liveSession = await sessionReadyPromise;
        } catch {
          return res.writeHead(503).end();
        }
        const meta = await liveSession.registerDynamicClient(parsed);
        return replyDynamicRegistration(res, 201, meta);
      }
      // A browser can reach /auth before the operator has pinned the callback.
      // Only a preceding registration probe enables automatic callback selection.
      if (req.method === 'GET' && urlPath === '/auth') {
        const params = new URL(req.url,origin).searchParams;
        const cid = params.get('client_id');
        const probe = probes.get(cid);
        if (probes.size) {
          const verified = projectRedirectHint(params,origin+endpoint,baseClientId,requestedScope,true);
          if (!verified || (!probe && cid !== baseClientId) || (autoRegisteredRedirect && autoRegisteredRedirect !== verified)) {
            authFailure = !probe && cid !== baseClientId
              ? 'client'
              : autoRegisteredRedirect && verified && autoRegisteredRedirect !== verified
                ? 'redirect'
                : (diagnoseProjectRedirectHint(params, origin + endpoint, baseClientId, requestedScope, true, projectCopy) ?? 'request');
            return res.writeHead(400).end();
          }
          autoRegisteredRedirect = verified;
          resolveAutoRedirect(verified);
          const live = await sessionReadyPromise.catch(() => null);
          if (!live) return res.writeHead(503).end();
          if (probe) await live.registerDynamicClient({ok:true,metadata:{...probe,redirect_uris:[verified]}});
          dispatched = true;
          return gate.dispatch(req,res);
        }
        authFailure = 'callback_unpinned';
        const hint = projectCopy && values.existing && projectRedirectHint(params, origin+endpoint);
        const locale = resolveLocale({ acceptLanguage: req.headers['accept-language'] });
        const tr = (key) => t(key, {}, locale);
        const guidance = hint
          ? `<p>${tr('callback.verify')}</p>
             <input readonly size="78" aria-label="${tr('callback.uri')}" value="${hint}">
             <p>${tr('callback.copy')}</p>`
          : `<p>${tr('callback.manual')}</p>`;
        return res.writeHead(409, {
          'content-type':'text/html; charset=utf-8', 'referrer-policy':'no-referrer',
          'content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        }).end(`<!doctype html><html lang="${locale}"><meta charset="utf-8"><title>${tr('callback.title')}</title>
          <h1>${tr('callback.heading')}</h1>
          ${guidance}
          <p>${tr('callback.refresh')}</p>
          <p>${tr('callback.retry')}</p></html>`);
      }
      // Gemini discovers the OAuth server + registration_endpoint as soon as its URL is typed.
      if (['/.well-known/oauth-authorization-server','/.well-known/openid-configuration'].includes(req.url) && req.method === 'GET') {
        return res.writeHead(200, { 'content-type':'application/json' }).end(JSON.stringify({
          issuer:origin, authorization_endpoint:origin+'/auth', token_endpoint:origin+'/token',
          registration_endpoint:origin+'/reg',
          revocation_endpoint:origin+'/token/revocation', response_types_supported:['code'],
          grant_types_supported:['authorization_code','refresh_token'], scopes_supported:[requestedScope],
          token_endpoint_auth_methods_supported:['none'], code_challenge_methods_supported:['S256'],
        }));
      }
      if ([path, '/.well-known/oauth-protected-resource'].includes(req.url) && req.method === 'GET') {
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          resource: origin + endpoint, authorization_servers: [origin], scopes_supported: [requestedScope],
        }));
      }
      if (req.url === endpoint && ['GET', 'HEAD', 'POST'].includes(req.method)) {
        return res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${origin + path}", scope="${requestedScope}"` }).end();
      }
      return res.writeHead(404).end();
    });
    console.log(`回调准备 ${gate.url}\nMCP 地址 ${origin + endpoint}\n关闭时间 ${expiresAt ?? '停止工作台时'}\n在 Gemini 粘贴 MCP 地址点击「下一个」自动注册，或手动粘贴 Redirect URI 后回车。`);
    status({ phase: 'awaiting_redirect', mcpUrl: origin + endpoint, autoRegister: true, expiresAt });
  }
  let redirectUri = presetRedirect;
  while (!redirectUri && !stopping) {
    const input = await Promise.race([
      terminal.next('Redirect URI> '),
      autoRedirectPromise.then((uri) => ({ autoUri: uri })),
    ]);
    if (input && typeof input === 'object' && input.autoUri) {
      redirectUri = input.autoUri;
      break;
    }
    if (input === 'quit') { await close(); break; }
    try { redirectUri = geminiRedirect(input); }
    catch { terminal.notify('请粘贴 Gemini 的完整 HTTPS Redirect URI。'); }
  }
  if (!stopping && redirectUri) {
    if (values.remember && !projectCopy && values.fresh) forgetGrants();
    if (values.ngrok && !presetRedirect) rememberRedirect = () => redirectCache(undefined,registration).save(origin,redirectUri);
    try {
      if (preflightPromise) await preflightPromise;
      if (cancelled || stopping) throw new Error('cancelled');
      session = await activateLocalOidc({ gate, readProject, previewImages, origin, redirectUri, projectCopy, autoApply, dynamicRegistration: true, remember:values.remember, ttlMs: stopAt - Date.now(),
        ...(assistant && { localApprovalUrl: process.env.OPENFILM_LOCAL_APPROVAL_URL || 'http://127.0.0.1:47839' }),
        ...(continuous && {binding:workbenchBinding(),storeDir:workbenchGrantDir(),legacyDirs:legacyProjectGrantDirs()}),
        notify: ({ receipt, scope, expiresAt }) => assistant ? report({ type: 'pending', expiresAt }) : terminal.notify(`待确认编号 ${receipt} · ${scope}`),
        record: diagnostic, trace: diagnostic, submitReview: correction?.submit ?? review?.submit,
        onValidated: correction?.onValidated,
      });
    } catch (err) {
      rejectSessionReady(err);
      throw err;
    }
    if (stopping) {
      rejectSessionReady(new Error('stopped'));
      await session.close();
    } else {
      const resumed = Boolean(continuous && presetRedirect && canResumeWorkbenchGrant());
      if (resumed) rememberCurrentProject();
      resolveSessionReady(session);
      gate.server.once('close', () => { if (!localOnly) void close(Date.now() >= stopAt ? 'timeout' : 'listener_exit'); });
      status({ phase: 'oauth_ready', mcpUrl: session.mcpUrl, resumed, reused: Boolean(values.ngrok && presetRedirect), autoRegistered: Boolean(autoRegisteredRedirect), expiresAt });
      console.log(`回环转发 ${gate.url}\nMCP 地址 ${session.mcpUrl}\n公开客户端 ID ${session.clientId}\n关闭时间 ${expiresAt ?? '停止工作台时'}`);
      console.log('核对浏览器等待页上的编号，再输入 approve <编号>。输入 quit 关闭并撤销。');
      if (review && !assistant) console.log('已启用合成工程待审。输入 editor 打开本机编辑器。');
      while (!stopping) {
        const input = await terminal.next('OpenFilm> ');
        if (input === 'quit') { await close(); break; }
        if (!assistant && review && input === 'editor') {
          const opened = await openBrowser(fixture.editorUrl);
          if (!opened.ok) terminal.notify('无法打开本机编辑器。');
        } else if (assistant) {
          const code = input.match(/^approve ([a-f0-9]{16})$/)?.[1];
          report({ type: 'approval', result: input === 'approve-pending' ? session.approvePending() : code ? session.approve(code) : 'unknown' });
        } else terminal.notify(approvalFeedback(input, session.approve));
      }
    }
  } else {
    rejectSessionReady(new Error('stopped'));
  }
} catch {
  if (stopping) await stopping;
  else if (cancelled) await close();
  else {
    console.error('临时联调未能启动。请核对本机终端、合成工程、完整 Google 回调和启动参数。');
    process.exitCode = 1;
    await close('error');
  }
}
