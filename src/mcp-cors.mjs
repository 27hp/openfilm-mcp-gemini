const discovery = '/.well-known/oauth-protected-resource';
const methods = new Map([
  ['/.well-known/oauth-authorization-server','GET'],
  ['/.well-known/openid-configuration','GET'],
  [discovery,'GET'], [discovery+'/project/mcp','GET'], [discovery+'/mcp','GET'],
  ['/reg','POST'], ['/token','POST'], ['/token/revocation','POST'],
  ['/project/mcp','GET, HEAD, POST'], ['/mcp','GET, HEAD, POST'],
]);

export function allowedOrigin(origin) {
  return origin === undefined || /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+google(?:usercontent)?\.com$/i.test(origin);
}

// Return true when the request has already been answered.
export function handleCors(req,res) {
  const origin = req.headers.origin;
  if (!allowedOrigin(origin)) {
    res.writeHead(403).end();
    return true;
  }
  const allowed = methods.get(req.url?.split('?')[0]);
  if (!allowed) return false;
  res.setHeader('Vary','Origin');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Access-Control-Allow-Methods',allowed+', OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, Accept, MCP-Protocol-Version');
    res.setHeader('Access-Control-Expose-Headers','WWW-Authenticate, MCP-Protocol-Version');
  }
  if (req.method !== 'OPTIONS') return false;
  res.writeHead(204).end();
  return true;
}
