import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';

// Real local OAuth server, test-only browser redirects and tool calls.
export async function authorizeLoopback({loopback, canonical, clientId, redirect, endpoint, until, command, snapshot, beforeAuth, beforeToken}) {
  assert.match(loopback, /^http:\/\/127\.0\.0\.1:\d+$/);
  const cookies = new Map();
  async function local(path, opts = {}) {
    const u = new URL(path,canonical);
    assert.equal(u.origin,canonical);
    const r = await fetch(loopback+u.pathname+u.search,{...opts,redirect:'manual',headers:{
      cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),...opts.headers}});
    for (const str of r.headers.getSetCookie()) {
      const [name,val]=str.split(';')[0].split('=');
      if (val) cookies.set(name,val); else cookies.delete(name);
    }
    return r;
  }
  for (const path of ['/control','/status','/approve','/review','/token/introspection']) assert.equal((await local(path)).status,404);
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ client_id:clientId, response_type:'code',redirect_uri:redirect,
    state:randomBytes(16).toString('hex'),code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url') });
  await beforeAuth?.(local, query);
  let r = await local('/auth?'+query), code, receipt;
  for (let i=0; i<6; i++) {
    const next = new URL(r.headers.get('location'),canonical);
    if (next.origin!==canonical) {
      assert.equal(next.origin+next.pathname,redirect);
      code=next.searchParams.get('code'); break;
    }
    r=await local(next);
    if (next.pathname.startsWith('/interaction/')) {
      const interactionHtml = await r.text();
      const link = interactionHtml.match(/href="([^"]+)" target="_blank"/)?.[1];
      receipt = link && new URL(link).hash.match(/^#approve=([a-f0-9]{16})$/)?.[1];
      assert.ok(receipt, 'interaction page must include a local confirmation link');
      await until(s=>s.pending);
      assert.ok(!JSON.stringify(await snapshot()).includes(receipt));
      // The local assistant consumes the signed receipt from its confirmation URL.
      await command('approve',receipt);
      await until(s=>s.approval==='approved');
      await command('approve',receipt,409);
      r=await local(next);
    }
  }
  assert.ok(code);
  await beforeToken?.();
  const grant=await (await local('/token',{method:'POST',body:new URLSearchParams({
    client_id:clientId,grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect
  })})).json();
  let token=grant.access_token;
  assert.ok(token);
  async function refresh() {
    const response=await local('/token',{method:'POST',body:new URLSearchParams({
      client_id:clientId,grant_type:'refresh_token',refresh_token:grant.refresh_token
    })});
    assert.equal(response.status,200);
    const next=await response.json();
    assert.ok(next.refresh_token && next.refresh_token!==grant.refresh_token);
    assert.ok(next.access_token && next.access_token!==token);
    grant.refresh_token=next.refresh_token;
    token=next.access_token;
    return next.expires_in;
  }
  const rpc=async(method,params)=> (await (await local(endpoint,{method:'POST',headers:{
    authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json()).result;
  return {local, rpc, refresh, refreshToken:grant.refresh_token, expiresIn:grant.expires_in, receipt, token, code, verifier};
}
