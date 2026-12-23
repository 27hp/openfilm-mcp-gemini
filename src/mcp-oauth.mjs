import { randomBytes } from 'node:crypto';

export const mcpReadScope = 'openfilm:synthetic:read';
export const mcpReviewScope = 'openfilm:synthetic:review';
export const projectReviewScope = 'openfilm:project:review';
export const projectEndpoint = '/project/mcp';
export const sessionWindowMs = 2 * 60 * 60_000;

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('OAuth 配置必须使用不含凭据或查询参数的 HTTPS 地址。');
  }
  return url;
}

export function isDynamicClientId(baseClientId, candidate) {
  return typeof baseClientId === 'string' && typeof candidate === 'string'
    && candidate.startsWith(baseClientId + '-dcr-')
    && /^[a-f0-9]{16,32}$/.test(candidate.slice(baseClientId.length + 5));
}

export function createMcpOAuth(config, request = fetch) {
  const scope = config.scope ?? mcpReadScope;
  if (![mcpReadScope,mcpReviewScope,projectReviewScope].includes(scope)) throw new Error('OAuth 联调权限无效。');
  const resource = httpsUrl(config.resource);
  const issuer = httpsUrl(config.issuer);
  const introspection = httpsUrl(config.introspection);
  const { clientId, subject, introspectionId, introspectionSecret, allowDynamicClients = false } = config;
  if (scope===projectReviewScope && clientId!=='openfilm-project') throw new Error('工程副本需要独立的工程客户端。');
  if (resource.pathname !== (scope===projectReviewScope ? projectEndpoint : '/mcp') || [clientId, subject, introspectionId, introspectionSecret].some(
    (value) => typeof value !== 'string' || !value.trim(),
  )) throw new Error('需要专用 /mcp 地址、Gemini 客户端、测试主体以及内省凭据。');
  const matchesClient = (actual) => actual === clientId || (allowDynamicClients && isDynamicClientId(clientId, actual));

  const credentialField = (value) => new URLSearchParams({ value }).toString().slice('value='.length);
  const credentials = Buffer.from(credentialField(introspectionId) + ':' + credentialField(introspectionSecret)).toString('base64');
  const discoveryPath = '/.well-known/oauth-protected-resource';
  const resourceMetadata = resource.origin + discoveryPath + resource.pathname;
  const metadata = { resource: resource.href, authorization_servers: [config.issuer],
    scopes_supported: [scope], bearer_methods_supported: ['header'] };
  const bearer = `Bearer resource_metadata="${resourceMetadata}", scope="${scope}"`;

  async function inspectToken(token) {
    const response = await request(introspection, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
      headers: { authorization: 'Basic ' + credentials, accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded', 'cache-control': 'no-store' },
      body: new URLSearchParams({ token, token_type_hint: 'access_token' }),
    });
    if (!response.ok) throw new Error('OAuth introspection unavailable');
    return response.json();
  }

  async function authorize(header) {
    const token = typeof header === 'string' && header.match(/^Bearer ([A-Za-z0-9._~+\/-]+=*)$/i)?.[1];
    if (!token) return { status: 401, challenge: bearer };
    let claims;
    try {
      claims = await inspectToken(token);
    } catch {
      return { status: 503 };
    }
    const now = Date.now() / 1000;
    const audience = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
    if (claims?.active !== true || claims.iss !== config.issuer || !audience.includes(resource.href)
        || !matchesClient(claims.client_id) || claims.sub !== subject
        || !Number.isSafeInteger(claims.exp) || claims.exp <= now
        || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now))
        || typeof claims.token_type !== 'string' || claims.token_type.toLowerCase() !== 'bearer') {
      return { status: 401, challenge: bearer + ', error="invalid_token"' };
    }
    if (typeof claims.scope !== 'string' || !claims.scope.split(/\s+/).includes(scope)) {
      return { status: 403, challenge: bearer + ', error="insufficient_scope"' };
    }
    return { status: 200 };
  }

  async function verifyProvider() {
    const issuerPath = issuer.pathname === '/' ? '' : issuer.pathname.replace(/\/$/, '');
    const url = config.authorizationMetadata
      ? httpsUrl(config.authorizationMetadata)
      : new URL('/.well-known/oauth-authorization-server' + issuerPath, issuer);
    try {
      if (url.origin !== issuer.origin) throw new Error();
      const res = await request(url, { redirect: 'error', signal: AbortSignal.timeout(4000) });
      if (!res.ok) throw new Error();
      const info = await res.json();
      if (info.issuer !== config.issuer || httpsUrl(info.introspection_endpoint).href !== introspection.href
          || !Array.isArray(info.response_types_supported) || !info.response_types_supported.includes('code')
          || !Array.isArray(info.code_challenge_methods_supported) || !info.code_challenge_methods_supported.includes('S256')) throw new Error();
      httpsUrl(info.authorization_endpoint);
      httpsUrl(info.token_endpoint);
      const probe = await inspectToken(randomBytes(24).toString('hex'));
      if (probe?.active !== false) throw new Error();
    } catch {
      throw new Error('未能核验 OAuth 提供方的授权、PKCE 或内省服务。');
    }
  }

  return { authorize, verifyProvider, resource: resource.href, discoveryPath, metadata, scope };
}

export function mcpOAuthFromEnv(env = process.env) {
  const config = {
    resource: env.OPENFILM_MCP_RESOURCE, issuer: env.OPENFILM_MCP_ISSUER,
    authorizationMetadata: env.OPENFILM_MCP_AUTH_METADATA, introspection: env.OPENFILM_MCP_INTROSPECTION,
    clientId: env.OPENFILM_MCP_CLIENT_ID, subject: env.OPENFILM_MCP_SUBJECT,
    introspectionId: env.OPENFILM_MCP_INTROSPECTION_ID, introspectionSecret: env.OPENFILM_MCP_INTROSPECTION_SECRET,
  };
  if (Object.entries(config).some(([name, value]) => name !== 'authorizationMetadata' && !value)) {
    throw new Error('缺少专用 HTTPS 地址或 OAuth 配置，服务未启动。');
  }
  try { return createMcpOAuth(config); } catch { throw new Error('专用 HTTPS 地址或 OAuth 配置无效，服务未启动。'); }
}
