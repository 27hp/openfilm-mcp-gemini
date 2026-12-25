import { handleCors, allowedOrigin } from './mcp-cors.mjs';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { t } from './i18n/index.mjs';
import { resolveLocale } from './i18n/node.mjs';
import { oidcRuntimeEntry } from './config.mjs';
import { replyProjectGatewayReady, startLocalMcp } from './mcp-local.mjs';
import { createMcpOAuth, isDynamicClientId, mcpReadScope, mcpReviewScope, projectReviewScope, projectEndpoint, sessionWindowMs } from './mcp-oauth.mjs';
import { openGrantStore, grantSeconds } from './remember-grant.mjs';

const discovery = '/.well-known/oauth-authorization-server';
const introspection = '/token/introspection';
const tester = 'local-workbench-operator';
const interactionLifetime = 120;
const rememberedTokenSeconds = 86400;
const routesFor = endpoint => new Map([
  [endpoint, ['GET', 'HEAD', 'POST']],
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

export const MAX_REGISTRATION_BYTES = 8192;
export const MAX_REGISTRATION_REDIRECTS = 16;
const MAX_UNAPPROVED_DYNAMIC_CLIENTS = 64;

export const REGISTER_REASONS = Object.freeze([
  'origin',
  'method',
  'content_type',
  'body_too_large',
  'bad_json',
  'bad_object',
  'missing_base_client',
  'redirect_empty',
  'redirect_count',
  'redirect_format',
  'redirect_host',
  'redirect_path',
  'response_types',
  'grant_types',
  'auth_method',
]);

export const AUTH_FAILURES = Object.freeze([
  'client',
  'redirect',
  'pkce',
  'request',
  'synthetic',
  'scope',
  'resource',
  'callback_unpinned',
]);

function classifyRedirectFailure(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return 'redirect_format';
  let url;
  try { url = new URL(value); } catch { return 'redirect_format'; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.href !== value) {
    return 'redirect_format';
  }
  if (!['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com',
    'oauth-redirect-test.googleusercontent.com'].includes(url.hostname)) {
    return 'redirect_host';
  }
  if (!/^\/[ra]\/[A-Za-z0-9_.-]+$/.test(url.pathname)) {
    return 'redirect_path';
  }
  return 'redirect_format';
}

export function parseDynamicRegistration(rawBody, baseClientId) {
  if (typeof baseClientId !== 'string' || !baseClientId) {
    return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'missing_base_client' };
  }
  let body;
  try {
    body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
  } catch {
    return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'bad_json' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'bad_object' };
  }
  const redirects = body.redirect_uris === undefined ? [] : body.redirect_uris;
  if (!Array.isArray(redirects)) {
    return { ok: false, status: 400, error: 'invalid_redirect_uri', reason: 'redirect_format', description: 'A valid Google HTTPS OAuth redirect URI is required.' };
  }
  if (redirects.length > MAX_REGISTRATION_REDIRECTS) {
    return { ok: false, status: 400, error: 'invalid_redirect_uri', reason: 'redirect_count', description: `At most ${MAX_REGISTRATION_REDIRECTS} Google HTTPS OAuth redirect URIs are allowed.` };
  }
  const redirectUris = [];
  for (const item of redirects) {
    if (typeof item !== 'string' || item.length > 512) {
      return { ok: false, status: 400, error: 'invalid_redirect_uri', reason: 'redirect_format', description: 'Only official Google HTTPS OAuth redirect URIs are allowed.' };
    }
    try {
      const clean = geminiRedirect(item);
      if (!redirectUris.includes(clean)) redirectUris.push(clean);
    } catch {
      return { ok: false, status: 400, error: 'invalid_redirect_uri', reason: classifyRedirectFailure(item), description: 'Only official Google HTTPS OAuth redirect URIs are allowed.' };
    }
  }
  if (body.response_types !== undefined) {
    if (!Array.isArray(body.response_types) || body.response_types.length !== 1 || body.response_types[0] !== 'code') {
      return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'response_types' };
    }
  }
  if (body.grant_types !== undefined) {
    if (!Array.isArray(body.grant_types) || !body.grant_types.includes('authorization_code')
        || !body.grant_types.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
      return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'grant_types' };
    }
  }
  const authMethod = body.token_endpoint_auth_method ?? 'none';
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(authMethod)) {
    return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'auth_method' };
  }
  const clientSecret = authMethod === 'none' ? null : randomBytes(32).toString('base64url');
  const suffix = authMethod === 'none'
    ? createHash('sha256').update(JSON.stringify([baseClientId, redirectUris.length ? redirectUris : 'probe-v1'])).digest('hex').slice(0, 16)
    : randomBytes(8).toString('hex');
  const dynamicId = `${baseClientId}-dcr-${suffix}`;
  const cleanName = typeof body.client_name === 'string'
    ? body.client_name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 80)
    : '';
  const metadata = {
    client_id: dynamicId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: authMethod,
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    ...(cleanName ? { client_name: cleanName } : {}),
  };
  if (!redirectUris.length) return { ok:true, probe:true, primaryRedirectUri:null, metadata };
  return { ok: true, primaryRedirectUri: redirectUris[0], metadata };
}

export async function readRegistrationRequest(req, baseClientId) {
  if (!allowedOrigin(req.headers.origin)) {
    return { ok: false, status: 403, error: 'invalid_request', reason: 'origin' };
  }
  if (!/^application\/json(?:\s*;|$)/i.test((req.headers['content-type'] ?? '').trim())) {
    return { ok: false, status: 400, error: 'invalid_client_metadata', reason: 'content_type' };
  }
  let raw = '';
  let bytes = 0;
  req.setEncoding('utf8');
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk, 'utf8');
    if (bytes > MAX_REGISTRATION_BYTES) {
      return { ok: false, status: 413, error: 'invalid_client_metadata', reason: 'body_too_large' };
    }
    raw += chunk;
  }
  return parseDynamicRegistration(raw, baseClientId);
}

export function replyDynamicRegistration(res, status, payload) {
  return res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    pragma: 'no-cache',
  }).end(JSON.stringify(payload));
}

// Validate before using the callback for a manual hint or completing a DCR probe.
export function diagnoseProjectRedirectHint(params, resource, baseId='openfilm-project', scope=projectReviewScope, dynamic=false, projectCopy=false) {
  const one = key => params.getAll(key).length === 1 ? params.get(key) : null;
  const id = one('client_id');
  if (id !== baseId && !(dynamic && isDynamicClientId(baseId,id))) return 'client';
  if (one('response_type') !== 'code' || !one('state')?.trim() ||
      params.getAll('prompt').some(value => value.split(/\s+/).includes('none'))) return 'request';
  if (one('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(one('code_challenge') ?? '')) return 'pkce';
  if (params.has('scope')) {
    const reqScope = one('scope');
    if (reqScope !== scope) {
      return projectCopy && [mcpReadScope, mcpReviewScope].includes(reqScope) ? 'synthetic' : 'scope';
    }
  }
  if (params.has('resource') && one('resource') !== resource) return 'resource';
  const uri = one('redirect_uri');
  if (!uri || uri.length > 512) return 'redirect';
  try { geminiRedirect(uri); } catch { return 'redirect'; }
  return null;
}

export function projectRedirectHint(params, resource, baseId='openfilm-project', scope=projectReviewScope, dynamic=false) {
  if (diagnoseProjectRedirectHint(params, resource, baseId, scope, dynamic)) return null;
  return geminiRedirect(params.get('redirect_uri'));
}

export async function loadOidcProvider() {
  return import(pathToFileURL(oidcRuntimeEntry()).href);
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
    dispatch(req,res) { return route(req,res); },
    stage(handler) { preflight = handler; },
    attach(handler) {
      if (route) throw new Error('入口已经启动。');
      route = handler;
    },
    close() { stop(server); },
  };
}

export async function activateLocalOidc({ gate, readProject, submitReview, onValidated, previewImages, origin, redirectUri, ttlMs = sessionWindowMs, remember = false, projectCopy = false, autoApply = false, dynamicRegistration = false, binding, storeDir, legacyDirs = [], localApprovalUrl, notify = () => {}, record, trace = () => {} }) {
  if (projectCopy && (!submitReview || (remember && (!storeDir || !/^[a-f0-9]{64}$/.test(binding))))) throw Error('工程授权必须绑定独立副本。');
  // Gemini keeps the original scope on reconnect. Never borrow the test registration.
  const clientId = projectCopy ? 'openfilm-project' : 'openfilm-synthetic';
  const isAllowedClient = (candidate) => candidate === clientId || (dynamicRegistration && isDynamicClientId(clientId, candidate));
  const unapprovedDynamic = new Map();
  const pendingProbes = new Map();
  const approvedDynamic = new Map();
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
  const grantTarget = projectCopy ? binding : 'TrailerVerify/creative/v1';
  const resolveClient = (candidateId) => {
    if (!dynamicRegistration || !isDynamicClientId(clientId, candidateId)) return undefined;
    for (const redirects of [[redirectUri], []]) {
      const parsed = parseDynamicRegistration({ redirect_uris: redirects }, clientId);
      if (parsed.metadata.client_id === candidateId) {
        return { ...parsed.metadata, redirect_uris: [redirectUri] };
      }
    }
    return undefined;
  };
  const store = remember
    ? await openGrantStore(
      [origin, dynamicRegistration ? 'dcr-v1' : redirectUri, clientId, requiredScope, grantTarget],
      storeDir,
      dynamicRegistration ? [origin, redirectUri, clientId, requiredScope, grantTarget] : null,
      { legacyDirs, resolveClient },
    )
    : null;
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
          if (indicator !== resource || !isAllowedClient(client.clientId)) throw new errors.InvalidTarget();
          return { scope: requiredScope, audience: resource, accessTokenFormat: 'opaque' };
        },
      },
    },
    ttl: { AccessToken: () => remember ? tokenSeconds : remaining(sessionSeconds), RefreshToken: () => remember ? grantSeconds : remaining(sessionSeconds),
      AuthorizationCode: 90, Interaction: interactionLifetime, Grant: remember ? grantSeconds : sessionSeconds,
      Session: sessionSeconds },
    issueRefreshToken: (_ctx, client) => isAllowedClient(client.clientId),
    rotateRefreshToken: true,
    renderError(ctx) { ctx.body = '授权请求无法完成。请回到 Gemini，重新发起连接。'; },
  };
  let provider;
  try { provider = new Provider(origin, config); }
  catch { store?.close(); throw new Error('本机 OAuth 提供方初始化失败。'); }
  provider.proxy = true;
  if (store) provider.on('grant.success', ctx => {
    if (ctx.oidc.params.grant_type !== 'authorization_code') return;
    const id = ctx.oidc.client.clientId;
    const meta = approvedDynamic.get(id);
    if (meta) ctx.res.once('finish', () => {
      if (!closed && ctx.res.statusCode === 200) store.persistClient(id,meta);
    });
  });
  const callback = provider.callback();
  const providerOrigin = (req) => {
    // The proxy origin is configured by the operator. Discard caller-supplied origin metadata.
    for (const header of Object.keys(req.headers)) if (header === 'forwarded' || header.startsWith('x-forwarded-')) delete req.headers[header];
    req.headers.host = canonical.host;
    req.headers['x-forwarded-proto'] = 'https';
  };
  // CORS is decided at the gateway, before oidc-provider's own middleware.
  const providerRequest = (req, res) => { delete req.headers.origin; providerOrigin(req); return callback(req, res); };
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

  function interactionPage(req, res, status, messageKey, receipt, poll = false) {
    const locale = resolveLocale({ acceptLanguage: req.headers['accept-language'] });
    const tr = (key) => t(key, {}, locale);
    const returnLink = receipt && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(localApprovalUrl ?? '')
      ? `<p><a href="${localApprovalUrl}/#approve=${receipt}" target="_blank" rel="noopener noreferrer">${tr('oauth.localLink')}</a></p>`
      : '';
    const nonce = poll ? randomBytes(16).toString('base64url') : null;
    const script = nonce ? `<script nonce="${nonce}">(() => {
      const check = async () => {
        try {
          const response = await fetch(location.pathname + '/status', { cache: 'no-store', credentials: 'same-origin' });
          if (response.ok) {
            const { state } = await response.json();
            if (state === 'approved' || state === 'submitted') { location.reload(); return; }
            if (state === 'expired' || state === 'missing') return;
          }
        } catch {}
        setTimeout(check, 1000);
      };
      setTimeout(check, 1000);
    })();</script>` : '';
    return res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
        + (nonce ? `; script-src 'nonce-${nonce}'; connect-src 'self'` : ''),
    }).end(`<!doctype html><html lang="${locale}"><meta charset="utf-8"><title>${tr('oauth.title')}</title>
      <p>${tr(messageKey)}</p>${returnLink}${receipt ? `<p>${tr('oauth.return')}</p>` : ''}${script}</html>`);
  }

  async function resolveRegisteredClient(candidateId) {
    if (candidateId === clientId) {
      return { client_id: clientId, redirect_uris: [redirectUri] };
    }
    if (!dynamicRegistration || !isDynamicClientId(clientId, candidateId)) {
      return null;
    }
    const mem = approvedDynamic.get(candidateId) ?? unapprovedDynamic.get(candidateId);
    if (mem) return mem;
    const probe = pendingProbes.get(candidateId);
    if (probe) {
      pendingProbes.delete(candidateId);
      return registerDynamicClient({ok:true,metadata:{...probe,redirect_uris:[redirectUri]}});
    }
    const found = await provider.Client.find(candidateId);
    if (!found) {
      // Gemini can retain its public client ID after local grants are forgotten.
      for (const redirects of [[redirectUri], []]) {
        const parsed = parseDynamicRegistration({redirect_uris:redirects},clientId);
        if (parsed.metadata.client_id === candidateId)
          return registerDynamicClient({...parsed,metadata:{...parsed.metadata,redirect_uris:[redirectUri]}});
      }
      return null;
    }
    if (!Array.isArray(found.redirectUris) || !found.redirectUris.length) return null;
    for (const u of found.redirectUris) {
      try { geminiRedirect(u); } catch { return null; }
    }
    const meta = found.metadata();
    approvedDynamic.set(candidateId, meta);
    return meta;
  }

  async function registerDynamicClient(parsed) {
    if (!dynamicRegistration || !parsed?.ok || !parsed.metadata) {
      throw new Error('动态注册未启用或元数据无效。');
    }
    const meta = parsed.metadata;
    if (!meta.redirect_uris.length) throw Error('缺少已验证的回调地址。');
    if (!isDynamicClientId(clientId, meta.client_id)) {
      throw new Error('动态客户端标识与当前作用域不匹配。');
    }
    if (!approvedDynamic.has(meta.client_id)) {
      if (unapprovedDynamic.has(meta.client_id)) {
        unapprovedDynamic.delete(meta.client_id);
      } else if (unapprovedDynamic.size >= MAX_UNAPPROVED_DYNAMIC_CLIENTS) {
        const oldestId = unapprovedDynamic.keys().next().value;
        unapprovedDynamic.delete(oldestId);
        await provider.Client.adapter.destroy(oldestId);
      }
      unapprovedDynamic.set(meta.client_id, meta);
    }
    await provider.Client.adapter.upsert(meta.client_id, meta, remember ? grantSeconds : sessionSeconds);
    return meta;
  }

  async function interaction(req, res, id) {
    let entry = intake.get(id);
    const expired = () => interactionPage(req, res, 410, 'oauth.expired');
    if (entry?.exp <= Date.now()) {
      return expired();
    }
    let details;
    const denied = () => interactionPage(req, res, 403, 'oauth.denied');
    try { details = await provider.interactionDetails(req, res); } catch { return denied(); }
    const clientMeta = await resolveRegisteredClient(details.params.client_id);
    if (details.uid !== id || !clientMeta || !clientMeta.redirect_uris.includes(details.params.redirect_uri)) {
      return denied();
    }
    if (details.prompt.name === 'login' || details.prompt.name === 'consent') {
      entry = intake.get(id);
      if ((entry?.exp ?? details.exp * 1000) <= Date.now()) return expired();
      if (!entry) {
        const now = Date.now();
        for (const [key, saved] of intake) if (saved.exp + interactionLifetime * 1000 <= now) intake.delete(key);
        const pending = [...intake.values()].filter((item) => item.exp > now && item.state !== 'submitted').length;
        if (pending >= 8) return interactionPage(req, res, 429, 'oauth.busy');
        const receipt = randomBytes(8).toString('hex');
        entry = { receipt, exp: details.exp * 1000, state: 'pending' };
        intake.set(id, entry);
        notify({ receipt, redirectUri: details.params.redirect_uri, resource, scope: requiredScope, expiresAt: entry.exp });
      }
      if (entry.state === 'submitted') {
        return interactionPage(req, res, 409, 'oauth.submitted');
      }
      if (entry.state === 'approved') {
        const generation = authorizationGeneration;
        entry.state = 'submitted';
        const login = details.prompt.name === 'login';
        if (!login && details.session?.accountId !== tester) return denied();
        const activeClientId = details.params.client_id;
        if (activeClientId !== clientId) {
          approvedDynamic.set(activeClientId, clientMeta);
          unapprovedDynamic.delete(activeClientId);
        }
        const grant = new provider.Grant({ accountId: tester, clientId: activeClientId });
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
          if (entry.state === 'submitted') entry.state = 'pending';
          return denied();
        }
      }
      let messageKey = 'oauth.waitOperator';
      if (projectCopy && autoApply) messageKey = remember ? 'oauth.waitAutoRemember' : 'oauth.waitAuto';
      if (projectCopy && !autoApply) messageKey = remember ? 'oauth.waitReviewRemember' : 'oauth.waitReview';
      return interactionPage(req, res, 200, messageKey, entry.receipt, true);
    }
    return denied();
  }
  function interactionStatus(req, res, id) {
    if (req.headers.origin && req.headers.origin !== canonical.origin && req.headers.origin !== new URL(gate.url).origin) {
      return res.writeHead(403).end();
    }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return res.writeHead(403).end();
    const entry = intake.get(id);
    const state = closed || !entry ? 'missing' : entry.exp <= Date.now() ? 'expired' : entry.state;
    return res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store', pragma: 'no-cache',
    }).end(JSON.stringify({ state }));
  }
  try {
    const oauth = createMcpOAuth({ resource, issuer: origin, clientId, allowDynamicClients: dynamicRegistration, subject: tester,
      introspection: origin + introspection, introspectionId, introspectionSecret, scope: requiredScope }, (url, options) => {
      const path = new URL(url).pathname;
      if (path !== discovery && path !== introspection) throw new Error('unexpected OAuth route');
      return fetch(privateUrl + path, options);
    });
    mcp = await startLocalMcp(readProject, { oauth, submitReview, onValidated, previewImages, publicCatalog: true, persistent:remember, autoApply, ttlMs, record });
    const expiresAt = remember ? Infinity : Date.parse(mcp.expiresAt);
    gate.attach(async (req, res) => {
      if (handleCors(req,res)) return;
      if (closed || Date.now() >= expiresAt) return res.writeHead(410).end();
      if (req.headers.host !== canonical.host && req.headers.host !== new URL(gate.url).host) return res.writeHead(403).end();
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) return res.writeHead(400).end();
      const target = new URL(req.url, origin);
      const path = req.url.split('?')[0];
      if (projectCopy && req.method === 'GET' && req.url === '/') return replyProjectGatewayReady(res, req);
      let authFailure;
      let registerReason;
      // Log only known stages, fixed labels and status codes. Never record user input,
      // redirect URLs, request bodies, headers, cookies, codes or token responses.
      const stage = path === '/token' ? 'token' : path === '/token/revocation' ? 'revoke' : path === '/reg' ? 'register' : path === '/auth' ? 'authorize'
        : path.startsWith('/auth/') ? 'resume' : path.startsWith('/interaction/') && !path.endsWith('/status') ? 'interaction'
        : path === endpoint ? 'mcp' : path.startsWith('/.well-known/') ? 'discovery' : null;
      if (stage) {
        const scope = target.searchParams.get('scope');
        const scopeKind = !scope ? 'omitted' : scope === mcpReadScope ? 'readonly' : scope === mcpReviewScope ? 'review' : scope === projectReviewScope ? 'project' : 'other';
        res.once('finish', () => trace({ at: new Date().toISOString(), stage, status: res.statusCode,
          ...(stage === 'authorize' && { scopeKind }),
          ...(authFailure && { authFailure }),
          ...(registerReason && { reason: registerReason }),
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
      const statusMatch = path.match(/^\/interaction\/([\w-]+)\/status$/);
      if (statusMatch && req.method === 'GET' && !target.search) {
        return interactionStatus(req, res, statusMatch[1]);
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
        if (dynamicRegistration) publicInfo.registration_endpoint = origin + '/reg';
        else delete publicInfo.registration_endpoint;
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(publicInfo));
      }
      if (dynamicRegistration && path === '/reg') {
        if (req.method !== 'POST' || target.search) {
          registerReason = 'method';
          return res.writeHead(405, { allow: 'POST' }).end();
        }
        const parsed = await readRegistrationRequest(req, clientId);
        if (!parsed.ok) {
          registerReason = parsed.reason;
          return replyDynamicRegistration(res, parsed.status, {
            error: parsed.error,
            ...(parsed.description ? { error_description: parsed.description } : {}),
          });
        }
        if (parsed.probe) {
          pendingProbes.set(parsed.metadata.client_id,parsed.metadata);
          if (pendingProbes.size > MAX_UNAPPROVED_DYNAMIC_CLIENTS)
            pendingProbes.delete(pendingProbes.keys().next().value);
          return replyDynamicRegistration(res,201,parsed.metadata);
        }
        const meta = await registerDynamicClient(parsed);
        return replyDynamicRegistration(res, 201, meta);
      }
      if (oidcRoutes.get(path)?.includes(req.method) || (req.method === 'GET' && /^\/auth\/[\w-]+$/.test(path))) {
        if (path === '/auth') {
          const params = target.searchParams;
          const refuse = reason => {
            authFailure = reason;
            return interactionPage(req, res, 400, 'oauth.mismatch');
          };
          const clientMeta = await resolveRegisteredClient(params.get('client_id'));
          if (!clientMeta) return refuse('client');
          if (!clientMeta.redirect_uris.includes(params.get('redirect_uri'))) return refuse('redirect');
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
      clientId, mcpUrl: resource, expiresAt: mcp.expiresAt, revoke, close, registerDynamicClient,
      approve(receipt) {
        const entry = [...intake.values()].find((item) => item.receipt === receipt);
        if (closed || Date.now() >= expiresAt) return 'closed';
        if (!entry) return 'unknown';
        if (entry.exp <= Date.now()) return 'expired';
        if (entry.state !== 'pending') return 'duplicate';
        entry.state = 'approved';
        return 'approved';
      },
      approvePending() {
        if (closed || Date.now() >= expiresAt) return 'closed';
        const now = Date.now();
        for (const [id, item] of intake) if (item.exp <= now) intake.delete(id);
        const pending = [...intake.values()].filter((item) => item.state === 'pending' && item.exp > now);
        if (pending.length > 1) return 'ambiguous';
        if (pending.length === 0) return 'unknown';
        pending[0].state = 'approved';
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
