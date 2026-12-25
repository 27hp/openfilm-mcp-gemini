import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { startCityCut } from '../src/city-cut.mjs';
import { parseDynamicRegistration } from '../src/mcp-oidc.mjs';
import { projectReviewScope } from '../src/mcp-oauth.mjs';
import { lastProject, workbenchBinding, workbenchGrantDir, legacyProjectGrantDirs, canResumeWorkbenchGrant, projectBinding, projectGrantDir } from '../src/project-grant.mjs';
import { canResume, grantSeconds, openGrantStore } from '../src/remember-grant.mjs';
import { verifiedCloudflared } from '../src/cloudflared.mjs';
import { authorizeLoopback } from './loopback-client.mjs';
import { launchBrowser, makeMedia } from './helpers.mjs';

const temp = join(WORKBENCH_ROOT,'tests','.tmp');
const canonical = 'https://example.test';
const redirect = 'https://oauth-redirect-test.googleusercontent.com/r/assistant-test';
const endpoint = '/project/mcp';
const origin = 'https://gemini.google.com';
const evil = 'https://evil.example';

async function controls(url) {
  const html = await (await fetch(url)).text();
  const headers = {origin:url,'x-local-key':html.match(/name="local-key" content="(\w+)"/)[1],'content-type':'application/json'};
  const snapshot = async () => (await fetch(url+'/status',{headers})).json();
  async function command(action,value,expected=200) {
    const {run} = await snapshot();
    const res = await fetch(url+'/control',{method:'POST',headers,body:JSON.stringify({action,value,run})});
    assert.equal(res.status,expected,await res.text());
  }
  async function until(matches) {
    for (let i=0;i<400;i++) {
      const state = await snapshot();
      if (matches(state)) return state;
      assert.notEqual(state.phase,'interrupted');
      assert.notEqual(state.reason,'error',state.problem);
      await delay(50);
    }
    assert.fail('timeout in '+(await snapshot()).phase);
  }
  return {snapshot,command,until};
}

function assertReleased({tunnelPid,configPath}) {
  assert.throws(()=>process.kill(tunnelPid,0),{code:'ESRCH'});
  assert.equal(existsSync(configPath),false);
}

async function setup(t,tunnel) {
  mkdirSync(join(temp,'ngrok-runtime'),{recursive:true});
  const root = mkdtempSync(join(temp,'lifetime-'));
  const saved = {...process.env};
  process.env.LOCALAPPDATA = root;
  if (process.platform==='darwin') process.env.HOME=root;
  process.env.OPENFILM_TUNNEL = tunnel;
  const tunnels = [], workers = [], argsList = [];
  let picker, cached = false;
  t.after(async () => {
    try {
      await picker?.close();
      for (const entry of tunnels) assertReleased(entry);
    } finally {
      for (const key of ['LOCALAPPDATA','OPENFILM_TUNNEL','HOME']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      rmSync(root,{recursive:true,force:true,maxRetries:5});
    }
  });
  picker = await startCityCut(0,{autoConnect:true,projectsRoot:root,worker(args) {
    const child = fork(join(WORKBENCH_ROOT,'tests/remember-local-worker.mjs'),args,{
      silent:true,windowsHide:true,execArgv:[],
      env:{...process.env,TEST_PROJECT_REDIRECT:redirect,MISSING_PROJECT:cached?'0':'1',TEST_COLLISION:workers.length?'':'ERR_NGROK_334'},
    });
    child.stdout.resume();
    child.stderr.resume();
    workers.push(child);
    argsList.push(args);
    child.on('message',msg=>{
      if (msg.type==='loopback') tunnels.push(msg);
      if (msg.type==='savedProjectRedirect') cached=true;
    });
    return child;
  }});
  const home=await controls(picker.url);
  async function prepare(name) {
    const path=join(root,name);
    makeMedia(path);
    mkdirSync(join(path,'.openfilm'));
    writeFileSync(join(path,'.openfilm/id'),'original-'+name);
    await home.command('prepare',{previews:false,path});
    const {url}=await home.snapshot();
    return {url,...await controls(url)};
  }
  return {root,home,prepare,tunnels,workers,argsList,cached:()=>cached};
}

async function checkGatewayReadiness(loopback) {
  const ready = await fetch(loopback + '/');
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(await ready.text(), /OpenFilm MCP 网关已就绪！.*已完成当前浏览器的 ngrok 访问预热，请关闭此标签页并回到 Gemini 连接 @OpenFilmCut。/);
  const head = await fetch(loopback + endpoint, { method: 'HEAD', headers: { origin } });
  assert.equal(head.status, 401);
  assert.match(head.headers.get('www-authenticate'), /^Bearer resource_metadata=/);
  assert.equal(head.headers.get('access-control-allow-origin'), origin);
  assert.equal(await head.text(), '');
}

async function cors(url) {
  for (const path of ['/.well-known/oauth-authorization-server','/.well-known/openid-configuration',
    '/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/project/mcp',
    '/reg','/token','/token/revocation',endpoint]) {
    const res=await fetch(url+path,{method:'OPTIONS',headers:{origin}});
    assert.equal(res.status,204);
    assert.equal(res.headers.get('access-control-allow-origin'),origin);
    assert.equal(res.headers.get('vary'),'Origin');
    assert.match(res.headers.get('access-control-allow-headers'),/MCP-Protocol-Version/);
    assert.match(res.headers.get('access-control-expose-headers'),/WWW-Authenticate/);
    if (path === endpoint) assert.match(res.headers.get('access-control-allow-methods'), /HEAD/);
    for (const method of ['OPTIONS',path.startsWith('/.well-known')?'GET':'POST'])
      assert.equal((await fetch(url+path,{method,headers:{origin:evil}})).status,403);
    if (path.startsWith('/.well-known')) {
      const result=await fetch(url+path,{headers:{origin}});
      assert.equal(result.status,200);
      assert.equal(result.headers.get('access-control-allow-origin'),origin);
    }
  }
}

test('workbench OAuth: ngrok collision, empty DCR, local approval, switch, refresh and forget', {timeout:100000}, async t=>{
  const {root,home,prepare,tunnels,workers,argsList,cached}=await setup(t,'ngrok');
  const a=await prepare('ProjectA');
  await a.command('connect',{continuous:true});
  await a.until(s=>s.phase==='awaiting_redirect');
  assert.ok(argsList[0].includes('--ngrok'));
  assert.equal(tunnels.length,2);
  assert.ok(tunnels[1].at-tunnels[0].at>=1490);
  assertReleased(tunnels[0]);
  const loopback=tunnels[1].url;
  await checkGatewayReadiness(loopback);
  const { ngrok } = await a.snapshot();
  assert.equal(typeof ngrok.systemConfigDetected, 'boolean');
  assert.ok(!Object.hasOwn(ngrok, 'binaryPath'));
  await a.command('importSystemNgrokToken', { extra: true }, 409);
  await cors(loopback);
  for (const bad of ['https://evilgoogle.com','https://google.com.evil.example','http://gemini.google.com','https://gemini.google.com:444','null'])
    assert.equal((await fetch(loopback+'/auth',{headers:{origin:bad}})).status,403);
  const probe=await fetch(loopback+'/reg',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:'{"redirect_uris":[]}',signal:AbortSignal.timeout(3000)});
  assert.equal(probe.status,201);
  assert.equal(probe.headers.get('access-control-allow-origin'),origin);
  const {client_id:clientId}=await probe.json();
  assert.equal(clientId,parseDynamicRegistration({},'openfilm-project').metadata.client_id);
  assert.equal(existsSync(workbenchGrantDir()),false);
  const {context}=await launchBrowser(join(root,'browser'));
  let query, client;
  try {
    const page=await context.newPage();
    client=await authorizeLoopback({loopback,canonical,clientId,redirect,endpoint,...a,
      async beforeAuth(local,params) {
        query=params;
        for (const extra of ['&state=x','&prompt=none','&scope=wrong','&resource=https://evil.example'])
          assert.equal((await local('/auth?'+params+extra)).status,400);
        assert.equal((await a.snapshot()).phase,'awaiting_redirect');
      },
      async command(action,value,expected) {
        if (expected) return a.command(action,value,expected);
        assert.equal(action,'approve');
        await page.goto(a.url+'/#approve='+value);
        await page.locator('#approve').click({timeout:10000});
      },
      beforeToken() {
        assert.equal(cached(),false);
        const db=new DatabaseSync(join(workbenchGrantDir(),'grants.db'),{readOnly:true});
        try { assert.equal(db.prepare("SELECT count(*) AS n FROM grants WHERE kind='Client'").get().n,0); }
        finally { db.close(); }
      },
    });
  } finally { await context.close(); }
  await a.until(s=>s.token);
  await checkGatewayReadiness(loopback);
  assert.ok(cached() && canResumeWorkbenchGrant());
  const db=new DatabaseSync(join(workbenchGrantDir(),'grants.db'),{readOnly:true});
  try { assert.equal(db.prepare("SELECT count(*) AS n FROM grants WHERE kind='Client'").get().n,1); }
  finally { db.close(); }
  assert.equal(lastProject().name,'ProjectA');
  await home.command('switch');
  assert.notEqual(workers[0].exitCode,null);
  assertReleased(tunnels[1]);
  await assert.rejects(fetch(loopback));
  const b=await prepare('ProjectB');
  await b.until(s=>s.phase==='oauth_ready' && s.resumed && s.token);
  assert.equal(lastProject().name,'ProjectB');
  const url=tunnels[2].url;
  await cors(url);
  const repeat=await fetch(url+'/reg',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'});
  assert.equal(repeat.status,201);
  assert.equal(repeat.headers.get('access-control-allow-origin'),origin);
  assert.equal((await repeat.json()).client_id,clientId);
  const call=(method,params,token=client.token)=>fetch(url+endpoint,{method:'POST',
    headers:{origin,authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const list=await call('tools/list',{});
  assert.equal(list.headers.get('access-control-allow-origin'),origin);
  assert.equal((await list.json()).result.tools.length,5);
  const summary={name:'get_project_summary',arguments:{}};
  assert.equal((await (await call('tools/call',summary)).json()).result.structuredContent.name,'ProjectB');
  const rotated=await fetch(url+'/token',{method:'POST',headers:{origin},body:new URLSearchParams({
    grant_type:'refresh_token',client_id:clientId,refresh_token:client.refreshToken})});
  assert.equal(rotated.status,200);
  assert.equal(rotated.headers.get('access-control-allow-origin'),origin);
  const next=await rotated.json();
  assert.ok(next.access_token && next.refresh_token!==client.refreshToken);
  assert.equal((await call('tools/call',summary,next.access_token)).status,200);
  await b.command('stop');
  await b.until(s=>!s.active);
  const legacy=projectGrantDir('review-legacy');
  mkdirSync(legacy,{recursive:true});
  writeFileSync(join(legacy,'grants.db'),'legacy');
  await b.command('forget');
  assert.equal(lastProject(),null);
  assert.equal(existsSync(join(legacy,'grants.db')),false);
  assert.equal(existsSync(workbenchGrantDir()),false);
  await b.command('connect',{continuous:true});
  await b.until(s=>s.phase==='oauth_ready');
  const fresh=tunnels[3].url;
  for (const token of [client.token,next.access_token])
    assert.equal((await fetch(fresh+endpoint,{headers:{authorization:'Bearer '+token}})).status,401);
  const auth=await fetch(fresh+'/auth?'+query,{redirect:'manual'});
  assert.match(auth.headers.get('location'),/\/interaction\//);
});

test('legacy review-* grants without Client row auto-migrate into global-v1 and refresh with 200', { timeout: 100000 }, async (t) => {
  const { home, prepare, tunnels } = await setup(t, 'ngrok');
  const a = await prepare('ProjectA');
  await a.command('connect', { continuous: true });
  await a.until((s) => s.phase === 'awaiting_redirect');
  const loopbackA = tunnels.at(-1).url;
  const probe = await fetch(loopbackA + '/reg', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: '{"redirect_uris":[]}',
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(probe.status, 201);
  const { client_id: clientId } = await probe.json();
  const client = await authorizeLoopback({ loopback: loopbackA, canonical, clientId, redirect, endpoint, ...a });
  await a.until((s) => s.token);
  await home.command('switch');

  const origStore = await openGrantStore(
    [canonical, 'dcr-v1', 'openfilm-project', projectReviewScope, workbenchBinding()],
    workbenchGrantDir(),
  );
  let rtPayload;
  let grantPayload;
  try {
    rtPayload = await origStore.adapter('RefreshToken').find(client.refreshToken);
    assert.ok(rtPayload?.grantId);
    grantPayload = await origStore.adapter('Grant').find(rtPayload.grantId);
    assert.ok(grantPayload);
  } finally {
    origStore.close();
  }

  const legacyDir = projectGrantDir('review-v033ok');
  const legacyStore = await openGrantStore(
    [canonical, redirect, 'openfilm-project', projectReviewScope, projectBinding('review-v033ok', 'legacy-project', false)],
    legacyDir,
  );
  try {
    await legacyStore.adapter('Grant').upsert(grantPayload.jti, grantPayload, grantSeconds);
    await legacyStore.adapter('RefreshToken').upsert(rtPayload.jti, rtPayload, grantSeconds);
  } finally {
    legacyStore.close();
  }
  const legacyDb = new DatabaseSync(join(legacyDir, 'grants.db'), { readOnly: true });
  try {
    assert.equal(legacyDb.prepare("SELECT count(*) AS n FROM grants WHERE kind='Client'").get().n, 0);
  } finally {
    legacyDb.close();
  }
  rmSync(workbenchGrantDir(), { recursive: true, force: true });
  assert.equal(existsSync(workbenchGrantDir()), false);
  assert.deepEqual(legacyProjectGrantDirs(), [legacyDir]);
  assert.equal(canResumeWorkbenchGrant(), true);

  const b = await prepare('ProjectB');
  await b.until((s) => s.phase === 'oauth_ready' && s.resumed && s.token);
  assert.equal(canResume(workbenchGrantDir()), true);
  assert.equal(existsSync(join(legacyDir, 'grants.db')), true);
  const loopbackB = tunnels.at(-1).url;
  const refreshed = await fetch(loopbackB + '/token', {
    method: 'POST',
    headers: { origin },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: client.refreshToken,
    }),
  });
  assert.equal(refreshed.status, 200);
  const next = await refreshed.json();
  assert.ok(next.access_token && next.refresh_token && next.refresh_token !== client.refreshToken);
  const summaryRes = await fetch(loopbackB + endpoint, {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + next.access_token, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_project_summary', arguments: {} } }),
  });
  assert.equal(summaryRes.status, 200);
  assert.equal((await summaryRes.json()).result.structuredContent.name, 'ProjectB');
});

test('cloudflared project selection, stop and unexpected exit release the quick tunnel', {timeout:60000}, async t=>{
  assert.throws(()=>verifiedCloudflared('relative.exe'));
  if (!existsSync(join(temp,'cloudflared-2026.12.2.exe'))) return t.skip('optional binary unavailable');
  const {prepare,tunnels,workers,argsList}=await setup(t,'cloudflared');
  const a=await prepare('CloudProject');
  for (const drop of [false,true]) {
    await a.command('connect',{continuous:true});
    await a.until(s=>s.phase==='awaiting_redirect');
    const args=argsList.at(-1);
    assert.ok(!args.includes('--ngrok'));
    assert.equal(args[args.indexOf('--cloudflared')+1],verifiedCloudflared());
    if (drop) workers.at(-1).send({type:'dropTestTunnel'});
    else await a.command('stop');
    await a.until(s=>!s.active);
    assertReleased(tunnels.at(-1));
  }
  // Neither and both providers must fail before opening the project or a tunnel.
  const bare=[...argsList[0]];
  bare.splice(bare.indexOf('--cloudflared'),2);
  for (const args of [bare,[...argsList[0],'--ngrok']]) {
    const child=fork(join(WORKBENCH_ROOT,'tests/remember-local-worker.mjs'),args,
      {silent:true,windowsHide:true,execArgv:[]});
    const closed=once(child,'close');
    const messages=[];
    child.on('message',msg=>messages.push(msg));
    const timer=setTimeout(()=>child.send({type:'stop'},()=>{}),5000);
    try {
      const [code]=await closed;
      assert.equal(code,1);
      assert.equal(messages.some(msg=>msg.type==='loopback'||msg.phase==='starting'),false);
    } finally {
      clearTimeout(timer);
      if (child.exitCode===null && child.signalCode===null) child.kill();
      await closed;
    }
  }
});
