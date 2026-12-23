import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WORKBENCH_ROOT } from './config.mjs';
import { startLocalMcp } from './mcp-local.mjs';
import { createMcpOAuth, mcpReadScope, mcpReviewScope, projectReviewScope, projectEndpoint, sessionWindowMs } from './mcp-oauth.mjs';
import { openGrantStore, grantSeconds } from './remember-grant.mjs';

const discovery = '/.well-known/oauth-authorization-server';
const introspection = '/token/introspection';
const tester = 'local-workbench-operator';
const interactionLifetime = 120;
const rememberedTokenSeconds = 86400;
const routesFor = endpoint => new Map([
  [endpoint, ['GET', 'POST']],
  ['/.well-known/oauth-protected-resource', ['GET']],
  ['/.well-known/oauth-protected-resource'+endpoint, ['GET']],
]);
const oidcRoutes = new Map([
  [discovery, ['GET']],
  ['/.well-known/openid-configuration', ['GET']],
  ['/jwks', ['GET']],
  ['/auth', ['GET']],
  ['/token', ['POST']],
  ['/token/revocation', ['POST']],
]);

export function geminiRedirect(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
      || !['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com',
        'oauth-redirect-test.googleusercontent.com'].includes(url.hostname)
      || !/^\/[ra]\/[A-Za-z0-9_.-]+$/.test(url.pathname) || url.href !== value) {
    throw new Error('请配置 Google 提供的完整 HTTPS 回调地址。');
  }
  return url.href;
}

// A previously registered connector may have no callback field in its UI.
// Offer only the canonical Google URI for manual confirmation on this computer.
// This is never a registration, an approval or a source of persisted state.
export function projectRedirectHint(params, resource) {
  const one = key => params.getAll(key).length === 1 ? params.get(key) : null;
  if (one('client_id') !== 'openfilm-project' || one('response_type') !== 'code' ||
      !one('state') || one('code_challenge_method') !== 'S256' ||
      !/^[A-Za-z0-9_-]{43}$/.test(one('code_challenge') ?? '') ||
      (params.has('scope') && one('scope') !== projectReviewScope) ||
      (params.has('resource') && one('resource') !== resource) ||
      params.getAll('prompt').some(value => value.split(' ').includes('none'))) return null;
  const uri = one('redirect_uri');
  if (!uri || uri.length > 512) return null;
  try { return geminiRedirect(uri); } catch { return null; }
}

export async function loadOidcProvider() {
  const entry = join(WORKBENCH_ROOT, 'tests', '.tmp', 'oidc-runtime', 'node_modules', 'oidc-provider', 'lib', 'index.js');
  return import(pathToFileURL(entry).href);
}

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

function stop(server) {
  server?.close();
  server?.closeAllConnections();
}

export async function startLocalOidcGate(port = 0) {
  let route;
  let preflight;
  const server = createServer({ requestTimeout: 35_000, headersTimeout: 5_000 }, (req, res) => {
    res.setHeader('cache-control', 'no-store');
    const handler = route ?? preflight;
    if (!handler) return res.writeHead(503).end();
    void Promise.resolve().then(() => handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });
  const url = await listen(server, port);
  return {
    server, url,
    stage(handler) { preflight = handler; },
    attach(handler) {
      if (route) throw new Error('入口已经启动。');
      route = handler;
    },
    close() { stop(server); },
  };
}

export async function activateLocalOidc({ gate, readProject, submitReview, onValidated, previewImages, origin, redirectUri, ttlMs = sessionWindowMs, remember = false, projectCopy = false, autoApply = false, binding, storeDir, notify = () => {}, record, trace = () => {} }) {
  if (projectCopy && (!submitReview || (remember && (!storeDir || !/^[a-f0-9]{64}$/.test(binding))))) throw Error('工程授权必须绑定独立副本。');
  // Gemini keeps the original scope on reconnect. Never borrow the test registration.
  const clientId = projectCopy ? 'openfilm-project' : 'openfilm-synthetic';
  const endpoint = projectCopy ? projectEndpoint : '/mcp';
  const mcpRoutes = routesFor(endpoint);
  const canonical = new URL(origin);
  if (canonical.origin !== origin || canonical.protocol !== 'https:') throw new Error('需要专用 HTTPS Origin。');
  geminiRedirect(redirectUri);
  if (remember ? !submitReview || ttlMs !== Infinity : !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > sessionWindowMs) throw new Error('OAuth 联调期限无效。');
  const sessionSeconds = Math.ceil(Math.min(sessionWindowMs, ttlMs) / 1000);
  // A remembered project avoids the two-hour session cutoff while keeping
  // access_token expires_in at 24 hours (safe against 32-bit ms overflow) and
  // refreshing automatically against the 30-day durable grant.
  const tokenSeconds = remember ? rememberedTokenSeconds : sessionSeconds;
  if (submitReview !== undefined && typeof submitReview !== 'function') throw new Error('OAuth 待审提交需要待审回调。');
  const requiredScope = projectCopy ? projectReviewScope : submitReview ? mcpReviewScope : mcpReadScope;
  const { Provider, errors } = await loadOidcProvider();
  const resource = origin + endpoint;
  const intake = new Map();
  const grants = new Set();
  const introspectionId = 'openfilm-resource';
  const introspectionSecret = randomBytes(32).toString('base64url');
  const cutoff = Date.now() + ttlMs;
  const remaining = max => Math.max(1, Math.min(max, Math.floor((cutoff - Date.now()) / 1000)));
  const store = remember ? await openGrantStore([origin,redirectUri,clientId,requiredScope,projectCopy ? binding : 'TrailerVerify/creative/v1'],storeDir) : null;
  const config = {
    ...(store && {adapter:store.adapter,expiresWithSession:()=>false}),
    clients: [{
      client_id: clientId, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none',
      response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'],
    }, {
      client_id: introspectionId, client_secret: introspectionSecret, token_endpoint_auth_method: 'client_secret_basic',
      response_types: [], grant_types: [], redirect_uris: [],
    }],
    jwks: { keys: [createSigningKey()] },
    cookies: { keys: [randomBytes(32).toString('base64url')], short: { secure: true }, long: { secure: true } },
    pkce: { required: () => true },
    findAccount: (_ctx, sub) => sub === tester ? { accountId: sub, claims: () => ({ sub }) } : undefined,
    interactions: { url: (_ctx, interaction) => '/interaction/' + interaction.uid },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      registration: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      introspection: { enabled: true, allowedPolicy: (_ctx, client) => client.clientId === introspectionId },
      revocation: { enabled: true, allowedPolicy: (_ctx, client, token) => client.clientId === token.clientId },
      resourceIndicators: {
        defaultResource: () => resource, useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, indicator, client) => {
          if (indicator !== resource || client.clientId !== clientId) throw new errors.InvalidTarget();
          return { scope: requiredScope, audience: resource, accessTokenFormat: 'opaque' };
        },
      },
    },
    ttl: { AccessToken: () => remember ? tokenSeconds : remaining(sessionSeconds), RefreshToken: () => remember ? grantSeconds : remaining(sessionSeconds),
      AuthorizationCode: 90, Interaction: interactionLifetime, Grant: remember ? grantSeconds : sessionSeconds,
      Session: sessionSeconds },
    issueRefreshToken: (_ctx, client) => client.clientId === clientId,
    rotateRefreshToken: true,
    renderError(ctx) { ctx.body = '授权请求无法完成。请回到 Gemini，重新发起连接。'; },
  };
  let provider;
  try { provider = new Provider(origin, config); }
  catch { store?.close(); throw new Error('本机 OAuth 提供方初始化失败。'); }
  provider.proxy = true;
  const callback = provider.callback();
  const providerOrigin = (req) => {
    // The proxy origin is configured by the operator. Discard caller-supplied origin metadata.
    for (const header of Object.keys(req.headers)) if (header === 'forwarded' || header.startsWith('x-forwarded-')) delete req.headers[header];
    req.headers.host = canonical.host;
    req.headers['x-forwarded-proto'] = 'https';
  };
  const providerRequest = (req, res) => { providerOrigin(req); return callback(req, res); };
  const privateServer = createServer({ requestTimeout: 5000, headersTimeout: 3000 }, (req, res) => {
    if (req.method === 'POST' && req.url === introspection || req.method === 'GET' && req.url === discovery) {
      return providerRequest(req, res);
    }
    return res.writeHead(404).end();
  });
  const privateUrl = await listen(privateServer);
  let mcp;
  let timer;
  let closed = false;
  let closing;
  let authorizationGeneration = 0;
  const close = () => {
    closing ??= Promise.resolve().then(async () => {
      closed = true;
      clearTimeout(timer);
      gate.close();
      stop(mcp?.server);
      stop(privateServer);
      if (store) { intake.clear(); store.close(); }
      else await revoke();
    });
    return closing;
  };
  async function revoke() {
    authorizationGeneration++;
    intake.clear();
    for (const id of grants) await (await provider.Grant.find(id, { ignoreExpiration: true }))?.destroy();
    grants.clear();
    store?.clear();
  }

  function interactionPage(res, status, message, receipt) {
    return res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    }).end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>OpenFilm 授权</title>
      <p>${message}</p>${receipt ? `<p>核对编号 <code>${receipt}</code></p><p>将编号复制到本机联调助手或在终端确认，然后回到此页，<a href="">检查确认结果</a>。</p>` : ''}</html>`);
  }

  async function interaction(req, res, id) {
    let entry = intake.get(id);
    const expired = () => interactionPage(res, 410, '这个授权编号已过期。请回到 Gemini，重新发起连接并核对新编号。');
    if (entry?.exp <= Date.now()) {
      return expired();
    }
    let details;
    const denied = () => interactionPage(res, 403, '无法恢复此授权请求。请在同一个浏览器窗口回到 Gemini，重新发起连接。');
    try { details = await provider.interactionDetails(req, res); } catch { return denied(); }
    if (details.uid !== id || details.params.client_id !== clientId || details.params.redirect_uri !== redirectUri) {
      return denied();
    }
    if (details.prompt.name === 'login' || details.prompt.name === 'consent') {
      entry = intake.get(id);
      if ((entry?.exp ?? details.exp * 1000) <= Date.now()) return expired();
      if (!entry) {
        const now = Date.now();
        for (const [key, saved] of intake) if (saved.exp + interactionLifetime * 1000 <= now) intake.delete(key);
        const pending = [...intake.values()].filter((item) => item.exp > now && item.state !== 'submitted').length;
        if (pending >= 8) return interactionPage(res, 429, '本机待确认请求过多。请完成已有请求，或稍后从 Gemini 重试。');
        const receipt = randomBytes(8).toString('hex');
        entry = { receipt, exp: details.exp * 1000, state: 'pending' };
        intake.set(id, entry);
        notify({ receipt, redirectUri, resource, scope: requiredScope, expiresAt: entry.exp });
      }
      if (entry.state === 'submitted') {
        return interactionPage(res, 409, '此编号已提交。请查看 Gemini 中的授权结果。如果未返回 Gemini，请从 Gemini 重新发起连接。');
      }
      if (entry.state === 'approved') {
        const generation = authorizationGeneration;
        entry.state = 'submitted';
        const login = details.prompt.name === 'login';
        if (!login && details.session?.accountId !== tester) return denied();
        const grant = new provider.Grant({ accountId: tester, clientId });
        grant.addResourceScope(resource, requiredScope);
        const grantId = await grant.save();
        if (authorizationGeneration !== generation) {
          await grant.destroy();
          return denied();
        }
        grants.add(grantId);
        try {
          return await provider.interactionFinished(req, res, { ...(login && { login: { accountId: tester } }), consent: { grantId } });
        } catch {
          grants.delete(grantId);
          await grant.destroy();
          return denied();
        }
      }
      return interactionPage(res, 200, projectCopy ? (autoApply ? (remember ? '正在授权此副本持续剪辑，最长记住 30 天。通过预检的方案将自动应用到独立副本并推送到 OpenFilm 桌面版。' : '正在等待本机确认本次工程副本的剪辑授权。通过预检的方案将自动应用到独立副本并推送到 OpenFilm 桌面版。') : (remember ? '正在授权此副本持续剪辑，最长记住 30 天。可读取、预检和提交待审，应用仍需本机确认。' : '正在等待本机确认本次工程副本的读取、预检和待审提交。不会直接应用剪辑。')) : '正在等待工作台所在电脑的操作者确认。', entry.receipt);
    }
    return denied();
  }
  try {
    const oauth = createMcpOAuth({ resource, issuer: origin, clientId, subject: tester,
      introspection: origin + introspection, introspectionId, introspectionSecret, scope: requiredScope }, (url, options) => {
      const path = new URL(url).pathname;
      if (path !== discovery && path !== introspection) throw new Error('unexpected OAuth route');
      return fetch(privateUrl + path, options);
    });
    mcp = await startLocalMcp(readProject, { oauth, submitReview, onValidated, previewImages, publicCatalog: true, persistent:remember, autoApply, ttlMs, record });
    const expiresAt = remember ? Infinity : Date.parse(mcp.expiresAt);
    gate.attach(async (req, res) => {
      if (closed || Date.now() >= expiresAt) return res.writeHead(410).end();
      if (req.headers.host !== canonical.host && req.headers.host !== new URL(gate.url).host) return res.writeHead(403).end();
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) return res.writeHead(400).end();
      const target = new URL(req.url, origin);
      const path = req.url.split('?')[0];
      let authFailure;
      // Log only known stages, fixed labels and status codes. Never record user input,
      // redirect URLs, request bodies, headers, cookies, codes or token responses.
      const stage = path === '/token' ? 'token' : path === '/token/revocation' ? 'revoke' : path === '/auth' ? 'authorize'
        : path.startsWith('/auth/') ? 'resume' : path.startsWith('/interaction/') ? 'interaction'
        : path === endpoint ? 'mcp' : path.startsWith('/.well-known/') ? 'discovery' : null;
      if (stage) {
        const scope = target.searchParams.get('scope');
        const scopeKind = !scope ? 'omitted' : scope === mcpReadScope ? 'readonly' : scope === mcpReviewScope ? 'review' : scope === projectReviewScope ? 'project' : 'other';
        res.once('finish', () => trace({ at: new Date().toISOString(), stage, status: res.statusCode,
          ...(stage === 'authorize' && { scopeKind }),
          ...(authFailure && { authFailure }),
          ...(stage === 'mcp' && { bearerPresent: /^Bearer +/i.test(req.headers.authorization ?? ''), originPresent: Boolean(req.headers.origin) }) }));
      }
      const names = mcpRoutes.get(path);
      if (names) {
        if (target.search || !names.includes(req.method)) return res.writeHead(405).end();
        const headers = {};
        for (const name of ['accept', 'authorization', 'content-type', 'mcp-protocol-version', 'origin']) {
          if (req.headers[name]) headers[name] = req.headers[name];
        }
        const method = req.method;
        const result = await fetch(new URL(path, mcp.url), { method, headers, redirect: 'error',
          signal: AbortSignal.timeout(30_000), ...(method === 'POST' && { body: req, duplex: 'half' }) });
        res.writeHead(result.status, Object.fromEntries([...result.headers].filter(([name]) =>
          ['allow', 'cache-control', 'content-type', 'www-authenticate'].includes(name))));
        return res.end(await result.text());
      }
      const match = path.match(/^\/interaction\/([\w-]+)$/);
      if (match && req.method === 'GET' && !target.search) {
        providerOrigin(req);
        return interaction(req, res, match[1]);
      }
      if ([discovery, '/.well-known/openid-configuration'].includes(path) && req.method === 'GET' && !target.search) {
        const result = await fetch(privateUrl + discovery);
        const { introspection_endpoint, introspection_endpoint_auth_methods_supported, ...publicInfo } = await result.json();
        // oidc-provider advertises identity scopes by default. This gateway
        // implements a single resource-only grant, with no offline/userinfo access.
        publicInfo.scopes_supported = [requiredScope];
        publicInfo.grant_types_supported = ['authorization_code', 'refresh_token'];
        publicInfo.response_types_supported = ['code'];
        publicInfo.token_endpoint_auth_methods_supported = ['none'];
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(publicInfo));
      }
      if (oidcRoutes.get(path)?.includes(req.method) || (req.method === 'GET' && /^\/auth\/[\w-]+$/.test(path))) {
        if (path === '/auth') {
          const params = target.searchParams;
          const refuse = reason => {
            authFailure = reason;
            return interactionPage(res,400,'此授权请求与本次连接不匹配。请查看本机 OpenFilm 助手的诊断提示，无需复制或分享地址栏内容。');
          };
          if (params.get('client_id') !== clientId) return refuse('client');
          if (params.get('redirect_uri') !== redirectUri) return refuse('redirect');
          if (params.get('code_challenge_method') !== 'S256' || !params.get('code_challenge')) return refuse('pkce');
          if (params.get('response_type') !== 'code' || !params.get('state') || params.get('prompt')?.split(' ').includes('none')) return refuse('request');
          // A missing scope selects the window's only advertised permission.
          // Either window still requires manual consent and the exact resource.
          if (params.getAll('scope').length > 1) return refuse('scope');
          if (params.get('scope') && params.get('scope') !== requiredScope) {
            return refuse(projectCopy && [mcpReadScope,mcpReviewScope].includes(params.get('scope')) ? 'synthetic' : 'scope');
          }
          if (params.getAll('resource').some((value) => value !== resource)) return refuse('resource');
          params.set('scope', requiredScope);
          params.set('prompt', 'consent');
          req.url = path + target.search;
        }
        return providerRequest(req, res);
      }
      return res.writeHead(404).end();
    });
    mcp.server.once('close', () => void close());
    if (!remember) {
      timer = setTimeout(() => void close(), Math.max(0, expiresAt - Date.now()));
      timer.unref();
    }
    return {
      clientId, mcpUrl: resource, expiresAt: mcp.expiresAt, revoke, close,
      approve(receipt) {
        const entry = [...intake.values()].find((item) => item.receipt === receipt);
        if (closed || Date.now() >= expiresAt) return 'closed';
        if (!entry) return 'unknown';
        if (entry.exp <= Date.now()) return 'expired';
        if (entry.state !== 'pending') return 'duplicate';
        entry.state = 'approved';
        return 'approved';
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function createSigningKey() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { ...privateKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig' };
}
