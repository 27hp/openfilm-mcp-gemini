import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { authorizeLoopback } from './loopback-client.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { launchBrowser, runLauncher, makeMedia } from './helpers.mjs';
import { projectController } from '../src/project-assistant.mjs';
import { prepareProjectCopy, bindProjectSession } from '../src/project-copy.mjs';
import { bindProject } from '../src/mcp-project.mjs';
import { trailerOps } from '../src/trailer-check.mjs';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { controller, serve, trackEvent } from '../src/gemini-assistant.mjs';

test('ngrok address conflict survives worker shutdown without exposing raw errors', () => {
  for (const code of ['ERR_NGROK_334','ERR_NGROK_4018','ERR_NGROK_334 private detail']) {
    const worker = new EventEmitter();
    const ctl = controller(() => worker, () => {}, {hasGrants:()=>false});
    ctl.command({action:'start',provider:'ngrok'});
    worker.emit('message',{type:'tunnelError',code});
    worker.emit('message',{type:'status',phase:'closed',reason:'error'});
    worker.emit('close');
    const {problem} = ctl.snapshot();
    if (code === 'ERR_NGROK_334') {
      assert.match(problem,/地址已被占用.*重新连接.*ERR_NGROK_334/);
      assert.doesNotMatch(problem,/检查 ngrok 登录凭据/);
    } else if (code === 'ERR_NGROK_4018') assert.match(problem,/登录凭据.*ERR_NGROK_4018/);
    else assert.doesNotMatch(problem,/ERR_NGROK|private detail/);
  }
});

test('fixed launcher UI and real worker disconnect when their isolated owner Studio stops', {
  timeout:60000, skip:process.platform!=='win32' || !existsSync(join(WORKBENCH_ROOT,'data/Projects/TrailerVerify/film.html')),
},async t=>{
  const root=join(WORKBENCH_ROOT,'tests','.tmp');
  mkdirSync(join(root,'ngrok-runtime'),{recursive:true});
  const data=mkdtempSync(join(root,'lifetime-'));
  runLauncher(['start','--no-open'],{data});
  t.after(()=>runLauncher(['stop'],{data}));
  let loopback, tunnelPid;
  const ctl=controller((...args)=>{
    assert.deepEqual(args,[true,true,true,'ngrok',false,true]);
    const child=fork(join(WORKBENCH_ROOT,'tests/remember-local-worker.mjs'),
      ['--assistant','--fixture','--trailer','--creative','--review','--ngrok','--remember'],
      {env:{...process.env,LOCALAPPDATA:data},silent:true,execArgv:[],windowsHide:true});
    child.stdout.resume();
    child.stderr.resume();
    child.on('message',msg=>{if(msg.type==='loopback') ({url:loopback,tunnelPid}=msg);});
    return child;
  },()=>{},{hasGrants:()=>false});
  const app=await serve({...ctl,snapshot:()=>({...ctl.snapshot(),ngrokReady:true})},0);
  t.after(()=>app.close());
  const {context}=await launchBrowser(join(data,'browser'));
  t.after(()=>context.close());
  const page=await context.newPage();
  await page.goto(app.url+'/#connect');
  await page.getByRole('button',{name:'连接 Gemini'}).waitFor({timeout:6000});
  assert.ok(await page.locator('#remember').isChecked());
  await page.locator('#toggle').click();
  await page.getByText('固定地址已就绪。',{exact:false}).waitFor({timeout:25000});
  assert.equal(ctl.snapshot().expires,null);
  assert.equal((await fetch(loopback+'/review')).status,404);
  assert.equal((await fetch(loopback+'/mcp')).status,401);
  await page.close();
  assert.equal(ctl.snapshot().active,true);
  assert.equal(process.kill(tunnelPid,0),true);
  runLauncher(['stop'],{data});
  for(let i=0;i<120 && ctl.snapshot().active;i++) await delay(100);
  assert.equal(ctl.snapshot().reason,'workbench_closed');
  assert.equal(ctl.snapshot().phase,'closed');
  assert.equal(ctl.snapshot().active,false);
  assert.throws(()=>process.kill(tunnelPid,0),{code:'ESRCH'});
  await assert.rejects(fetch(loopback+'/mcp'));
});

test('catalog, rejected plan, unknown and unauthorized calls do not pass the run', () => {
  const s = controller().snapshot();
  trackEvent(s,{method:'tools/list',outcome:'catalog_only'});
  assert.ok(s.catalog && !s.authenticatedList);
  trackEvent(s,{method:'tools/call',tool:'validate_plan',outcome:'rejected'});
  trackEvent(s,{method:'tools/call',tool:'submit_plan',outcome:'ok'});
  trackEvent(s,{method:'tools/call',outcome:'authorization_required'});
  assert.equal(s.denied,1);
  assert.deepEqual(Object.values(s.calls),['waiting','waiting','rejected']);
});

test('only approved HTTP stage codes are kept, and errors cannot count as successful tools', () => {
  const s=controller().snapshot();
  trackEvent(s,{stage:'token',status:200});
  assert.equal(s.token,true);
  trackEvent(s,{stage:'mcp',status:401,bearerPresent:true,secret:'not-for-display'});
  assert.equal(s.token,false);
  trackEvent(s,{stage:'mcp',status:200,bearerPresent:false});
  trackEvent(s,{stage:'token',status:400});
  trackEvent(s,{stage:'authorize',status:'not-for-display'});
  trackEvent(s,{stage:'not-for-display',status:200});
  assert.deepEqual(s.http,{mcp:200,authenticatedRequest:401,token:400});
  assert.equal(s.token,false);
  assert.equal(s.catalog,false);
  assert.ok(!JSON.stringify(s).includes('not-for-display'));
  trackEvent(s,{stage:'authorize',status:400,authFailure:'not-for-display'});
  assert.equal(s.authFailure,undefined);
  trackEvent(s,{stage:'authorize',status:400,authFailure:'redirect'});
  assert.equal(s.authFailure,'redirect');
  trackEvent(s,{stage:'authorize',status:409,authFailure:'callback_unpinned'});
  assert.equal(s.authFailure,'callback_unpinned');
  trackEvent(s,{stage:'authorize',status:303});
  assert.equal(s.authFailure,undefined);
  trackEvent(s,{stage:'register',status:400,reason:'not-for-display'});
  assert.equal(s.registerReason,undefined);
  trackEvent(s,{stage:'register',status:400,reason:'redirect_host'});
  assert.equal(s.http.register,400);
  assert.equal(s.registerReason,'redirect_host');
  trackEvent(s,{stage:'register',status:201});
  assert.equal(s.http.register,201);
  assert.equal(s.registerReason,undefined);
  trackEvent(s,{method:'tools/call',tool:'get_visual_preview',outcome:'ok'});
  assert.equal(s.calls.get_visual_preview,'ok');
  assert.equal(s.token,true);
  trackEvent(s,{method:'tools/call',tool:'get_visual_preview',outcome:'error'});
  assert.equal(s.calls.get_visual_preview,'error');
  trackEvent(s,{method:'tools/call',tool:'unknown_tool',outcome:'ok'});
  assert.equal(Object.hasOwn(s.calls,'unknown_tool'),false);
  assert.equal(controller().snapshot().http,undefined);
});

test('approval link completes local project authorization without a visible code form', { timeout: 30000 }, async (t) => {
  const sent = [];
  const child = new EventEmitter();
  child.connected = true;
  child.send = (msg) => {
    sent.push(msg);
    if (msg.type === 'stop') queueMicrotask(() => child.emit('close'));
  };
  const ctl = controller(() => child, () => {}, { hasGrants: () => false, forgetGrants() {} });
  t.after(() => ctl.close());
  ctl.command({ action: 'start', run: ctl.snapshot().run });
  child.emit('message', { type: 'status', phase: 'oauth_ready', mcpUrl: 'https://workbench.example.test/mcp',
    expiresAt: new Date(Date.now() + 60_000).toISOString() });
  child.emit('message', { type: 'pending', expiresAt: Date.now() + 60_000, receipt: '0123456789abcdef' });
  assert.equal(ctl.snapshot().phase, 'oauth_ready');
  assert.ok(ctl.snapshot().pending);
  assert.equal(JSON.stringify(ctl.snapshot()).includes('0123456789abcdef'), false);
  const run = ctl.snapshot().run;
  const app = await serve({
    ...ctl,
    snapshot: () => ({
      ...ctl.snapshot(),
      info: { name: 'Synthetic', stage: { w: 1920, h: 1080 }, duration: 0, trackCount: 0, clipCount: 0 },
    }),
  }, 0, true);
  t.after(() => app.close());
  const root = mkdtempSync(join(WORKBENCH_ROOT, 'tests', '.tmp', 'approval-link-'));
  const { context } = await launchBrowser(join(root, 'browser'));
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(app.url + '/#approve=0123456789abcdef');
  await page.locator('#approve').waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await page.locator('#confirm').isHidden(), false);
  assert.equal(await page.locator('#code').count(), 0);
  assert.equal(await page.locator('#approve').count(), 1);
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(sent.length, 0, 'navigation alone must not approve');
  await page.reload();
  await page.locator('#approve').waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await page.locator('#approve').count(), 1, 'sessionStorage restores the local confirmation button');
  const approvalResponsePromise = page.waitForResponse(response => response.url() === app.url + '/control');
  await page.locator('#approve').click();
  const approvalResponse = await approvalResponsePromise;
  assert.equal(approvalResponse.status(), 200);
  assert.deepEqual(sent.at(-1), { value: 'approve 0123456789abcdef' });
  assert.equal(ctl.snapshot().approval, 'checking');
  assert.throws(() => ctl.command({ action: 'approve', run, value: '0123456789abcdef' }), /此步骤已完成或尚未就绪/);
  child.emit('message', { type: 'approval', result: 'approved' });
  assert.equal(ctl.snapshot().approval, 'approved');
  assert.equal(ctl.snapshot().pending, undefined);
  assert.equal(JSON.stringify(ctl.snapshot()).includes('0123456789abcdef'), false);
  assert.throws(() => ctl.command({ action: 'approve', run, value: '0123456789abcdef' }), /此步骤已完成或尚未就绪/);
});

test('offline recovery validates a pasted plan without a tunnel, then waits for editor consent', {timeout:45000},async t=>{
  const src=join(mkdtempSync(join(WORKBENCH_ROOT,'tests/.tmp/lifetime-')),'offline');
  makeMedia(src);
  writeFileSync(join(src,'film.html'),'<html><head><meta name="viewport" content="width=320, height=400"></head><body><section><video id="test-shot" src="assets/clip-a.mp4#t=0,1"></video></section></body></html>');
  const copy=prepareProjectCopy(src), id=basename(copy.paths.data);
  runLauncher(['start','--no-open'],{data:copy.paths.data});
  t.after(()=>runLauncher(['stop'],{data:copy.paths.data}));
  const session=await bindProjectSession(id);
  const {input}=await (await bindProject(copy.folder,copy.paths))();
  const ctl=await projectController(id,()=>assert.fail('unexpected external worker'));
  const app=await serve(ctl,0,true);
  t.after(()=>app.close());
  const {context}=await launchBrowser(join(copy.paths.data,'offline-browser'));
  t.after(()=>context.close());
  const page=await context.newPage();
  await page.goto(app.url+'/#paste');
  const plan={openfilm_plan:1,project:input.projectId,rev:input.rev,summary:'本机中文方案',ops:[
    {op:'insert',track:0,at:1,clip:{id:'offline-check',src:'assets/clip-b.mp4',time:[0,1]}}]};
  const paste=async value=>{
    await page.locator('#planText').fill(value);
    await page.locator('#pastePlan').click();
  };
  await paste(JSON.stringify({...plan,rev:'stale'}));
  await page.locator('#error').filter({hasText:'未通过预检'}).waitFor({timeout:6000});
  assert.equal(ctl.snapshot().active,false);
  await paste(' '.repeat(2400)+JSON.stringify(plan));
  await page.getByText('本机预检通过',{exact:true}).waitFor({timeout:10000});
  assert.equal(ctl.snapshot().reviewStage,'pending');
  assert.equal(ctl.snapshot().offline,true);
  assert.equal(ctl.snapshot().token,false);
  await page.goto(session.editorUrl);
  const dialog=page.locator('.wab-box').filter({hasText:'本机中文方案'});
  await dialog.waitFor({timeout:10000});
  assert.deepEqual(readFileSync(join(copy.folder,'film.html')),readFileSync(join(src,'film.html')));
  await dialog.getByRole('button',{name:'丢弃方案',exact:true}).click();
  for(let n=0;n<50 && ctl.snapshot().reviewStage==='pending';n++) await delay(100);
  assert.equal(ctl.snapshot().reviewStage,'discarded');
  assert.deepEqual(readFileSync(join(copy.folder,'film.html')),readFileSync(join(src,'film.html')));
});

test('local assistant rejects foreign origins, missing headers and stale sessions',async t => {
  const app = await serve(controller(() => { throw Error('unexpected start'); }),0);
  t.after(() => app.close());
  const html = await (await fetch(app.url)).text();
  const key = html.match(/name="local-key" content="(\w+)"/)[1];
  const headers = { 'x-local-key':key, 'content-type':'application/json' };
  assert.equal((await fetch(app.url+'/status')).status,403);
  assert.equal((await fetch(app.url+'/status',{headers})).status,200);
  assert.equal((await fetch(app.url+'/app.js')).status,200);
  assert.equal((await fetch(app.url+'/app.css')).status,200);
  for (const origin of ['', 'https://external.example.test']) {
    const r = await fetch(app.url+'/control',{method:'POST',headers:{...headers,origin},body:'{"action":"start"}'});
    assert.equal(r.status,403);
  }
  const post = body => fetch(app.url+'/control',{method:'POST',headers:{...headers,origin:app.url},body});
  assert.equal((await post('{"action":"start","run":"stale"}')).status,409);
  assert.equal((await post('{"action":"approve","value":"0000000000000000"}')).status,409);
  assert.equal((await post('x'.repeat(2200))).status,413);
});

for (const modeName of ['read','review','trailer','creative','copy','existing','missing']) test('real CLI via IPC, simulated Google client, local approval, ' + modeName,
  {timeout:85000, skip: ['creative','trailer'].includes(modeName) && !existsSync(join(WORKBENCH_ROOT,'data/Projects/TrailerVerify/film.html'))}, async t => {
  const creativeMode = modeName === 'creative', trailerMode = creativeMode || modeName === 'trailer', reviewMode = modeName !== 'read';
  const existing=modeName==='existing', missing=modeName==='missing', copyMode=modeName==='copy'||existing||missing;
  const canonical = copyMode?'https://example.test':'https://workbench.example.test';
  const clientId=copyMode?'openfilm-project':'openfilm-synthetic';
  const endpoint=copyMode?'/project/mcp':'/mcp';
  const redirect = existing?'https://oauth-redirect-test.googleusercontent.com/r/project-test':'https://oauth-redirect-test.googleusercontent.com/r/assistant-test';
  let redirectSaved=false;
  let output = '';
  const saved = [];
  let copy,source,editorUrl;
  let approvalUrl;
  if(copyMode){
    const dir=mkdtempSync(join(WORKBENCH_ROOT,'tests/.tmp/lifetime-'));
    source=join(dir,'source');
    makeMedia(source);
    writeFileSync(join(source,'film.html'),'<html><head><meta name="viewport" content="width=320, height=400"></head><body><section><video id="test-shot" src="assets/clip-a.mp4#t=0,1"></video></section></body></html>');
    mkdirSync(join(source,'.openfilm/chat'),{recursive:true});
    writeFileSync(join(source,'.openfilm/chat/private.json'),'{}');
    copy=prepareProjectCopy(source);
    assert(!existsSync(join(copy.folder,'.openfilm/chat')));
    runLauncher(['start','--no-open'],{data:copy.paths.data});
    t.after(()=>runLauncher(['stop'],{data:copy.paths.data}));
    editorUrl=(await bindProjectSession(basename(copy.paths.data))).editorUrl;
  }
  const ctl = copyMode ? await projectController(basename(copy.paths.data),args=>{
    const child=fork(join(WORKBENCH_ROOT,'tests/remember-local-worker.mjs'),args,{
      env:{...process.env,LOCALAPPDATA:join(source,'..'),MISSING_PROJECT:missing?'1':'0',OPENFILM_LOCAL_APPROVAL_URL:approvalUrl},silent:true,execArgv:[],windowsHide:true});
    child.on('message',m=>{if(m.type==='savedProjectRedirect') redirectSaved=true;});
    child.stdout.on('data',b=>{output+=b;});
    child.stderr.resume();
    return child;
  },existing||missing) : controller((mode,trailer,creative) => {
    assert.equal(creative,creativeMode);
    assert.equal(trailer,trailerMode);
    assert.equal(mode,reviewMode);
    const child = fork(join(WORKBENCH_ROOT,'src/mcp-oidc-cli.mjs'),
      ['--assistant','--fixture',...(mode ? ['--review'] : []),...(trailer ? ['--trailer'] : []),...(creative ? ['--creative'] : []),'--origin',canonical], {silent:true,execArgv:[],windowsHide:true,env:{...process.env,OPENFILM_LOCAL_APPROVAL_URL:approvalUrl}});
    child.stdout.on('data', b => { output += b; });
    child.stderr.resume();
    return child;
  }, s => saved.push(JSON.stringify(s)));
  const app = await serve(ctl,0,copyMode);
  t.after(() => app.close());
  approvalUrl = app.url;
  const key = (await (await fetch(app.url)).text()).match(/name="local-key" content="(\w+)"/)[1];
  const command = async (action,value,expected=200) => {
    const r = await fetch(app.url+'/control',{method:'POST',headers:{
      'x-local-key':key,origin:app.url,'content-type':'application/json'},
      body:JSON.stringify({action,value,run:ctl.snapshot().run})});
    assert.equal(r.status,expected);
  };
  async function until(fn) {
    const end = Date.now()+40000;
    while (!fn(ctl.snapshot())) {
      if (Date.now()>end || (!ctl.snapshot().active && ctl.snapshot().run)) assert.fail('unexpected phase: '+ctl.snapshot().phase);
      await delay(25);
    }
  }
  await command(copyMode?'connect':creativeMode ? 'startCreative' : trailerMode ? 'startTrailer' : reviewMode ? 'startReview' : 'start',existing?'extended':undefined);
  await command('start',null,409);
  if(!existing) {
  await until(s => s.phase === 'awaiting_redirect' && output.includes('回调准备'));
  const before = output.match(/回调准备 (http:\/\/127\.0\.0\.1:\d+)/)[1];
  const early = await fetch(before+'/auth?state=private-marker&redirect_uri='+encodeURIComponent(redirect),{redirect:'error'});
  assert.equal(early.status,409);
  assert.equal(early.headers.get('cache-control'),'no-store');
  assert.equal(early.headers.get('referrer-policy'),'no-referrer');
  const hint=await early.text();
  assert.match(hint,/Copy redirect URI/);
  assert.doesNotMatch(hint,/private-marker|googleusercontent/);
  assert.equal((await fetch(before+'/auth',{method:'POST'})).status,404);
  assert.equal(ctl.snapshot().phase,'awaiting_redirect');
  assert.equal(ctl.snapshot().pending,undefined);
  await command('redirect','https://example.org/r/other',409);
  await command('redirect',redirect);
  await command('redirect',redirect,409);
  }
  await until(s => s.phase === 'oauth_ready' && output.includes('回环转发'));
  const remaining=ctl.snapshot().expires-Date.now();
  assert.ok(remaining>7140000 && remaining<=7200000);
  if (copyMode) await command('pastePlan','{}',409);
  const loopback = output.match(/回环转发 (http:\/\/127\.0\.0\.1:\d+)/)[1];
  const {local, rpc, receipt, token, code, verifier} = await authorizeLoopback({
    loopback, canonical, clientId, redirect, endpoint, until, command, snapshot:ctl.snapshot,
    beforeAuth: async (local, query) => {
      if(copyMode){
        assert.equal((await local('/mcp')).status,404);
        assert.equal((await local('/auth?'+query.toString().replace(clientId,'openfilm-synthetic')+'&scope=openfilm%3Asynthetic%3Areview')).status,400);
        assert.equal(redirectSaved,false);
        if (existing) {
          assert.equal(ctl.snapshot().reused,true);
          assert.equal(ctl.snapshot().token,false);
          const refused=await local('/auth?'+query+'&scope=openfilm%3Asynthetic%3Areview');
          assert.equal(refused.status,400);
          const reason=await refused.text();
          assert.match(reason,/本机 OpenFilm 助手/);
          assert.ok(!reason.includes(query.get('state')) && !reason.includes(redirect));
          await until(s=>s.authFailure==='synthetic');
          assert.equal(ctl.snapshot().pending,undefined);
          assert.equal((await local(endpoint,{headers:{authorization:'Bearer previous-grant'}})).status,401);
          assert.equal((await local('/token',{method:'POST',body:new URLSearchParams({client_id:clientId,grant_type:'refresh_token',refresh_token:'previous-grant'})})).status,400);
          await until(s=>s.http?.authenticatedRequest===401 && s.http?.token===400);
          assert.equal(ctl.snapshot().token,false);
          assert.ok(!JSON.stringify(ctl.snapshot()).includes('previous-grant'));
          query.set('scope','openfilm:project:review');
          query.set('resource',canonical+endpoint);
        }
        assert.equal((await local(endpoint)).status,401);
        assert.equal((await (await local('/.well-known/oauth-protected-resource'+endpoint)).json()).resource,canonical+endpoint);
      }
    },
  });
  assert.equal((await rpc('tools/list',{})).tools.length,reviewMode ? 5 : 4);
  const call=async(name,args={})=>(await rpc('tools/call',{name,arguments:args})).structuredContent;
  const summary = await rpc('tools/call',{name:'get_project_summary',arguments:{}});
  assert.deepEqual(summary.content.map(item => item.type), ['text']);
  assert.equal(summary.structuredContent.preview,undefined);
  const {project,rev,assets}=summary.structuredContent;
  if (creativeMode) {
    assert.equal(ctl.snapshot().creativeMode,true);
    assert.equal((await call('get_timeline')).tracks.length,8);
    const args = volume => ({plan:JSON.stringify({openfilm_plan:1,project,rev,summary:'测试自主方案',ops:[
      {op:'props',edits:[{clip:'sfx-hit',prop:'volume',value:volume}]}]})});
    assert.equal((await call('submit_plan',args(0.35))).ok,false);
    assert.equal((await call('validate_plan',args(0.35))).ok,true);
    assert.equal((await call('submit_plan',args(0.4))).ok,false);
    assert.equal((await call('submit_plan',args(0.35))).status,'pending_local_review');
    await until(s=>s.reviewStage==='pending');
    assert.equal((await call('get_timeline')).rev,rev);
    assert.equal(ctl.snapshot().correction,undefined);
    assert.ok(!saved.join('').includes('sfx-hit'));
  } else if (trailerMode) {
    assert.equal(assets.find(a=>a.path==='assets/bulletTime.webm').dur,2.5);
    assert.equal((await call('get_timeline')).tracks.length,8);
    const args = end => ({plan:JSON.stringify({openfilm_plan:1,project,rev,ops:trailerOps(end)})});
    assert.equal((await call('submit_plan',args(2.5))).ok,false);
    assert.equal((await call('validate_plan',args(2.5))).ok,true);
    assert.equal((await call('submit_plan',args(2.5))).ok,false);
    assert.equal((await call('validate_plan',args(9))).ok,false);
    await until(s=>s.correction==='rejected');
    assert.equal((await call('validate_plan',args(2.5))).ok,true);
    await until(s=>s.correction==='corrected');
    assert.equal((await call('submit_plan',args(2.4))).ok,false);
    assert.equal((await call('submit_plan',args(2.5))).status,'pending_local_review');
    await until(s=>s.reviewStage==='pending');
    assert.equal((await call('get_timeline')).rev,rev);
    assert.equal((await local('/editor')).status,404);
    assert.ok(!saved.join('').includes('cut-7-D'));
  } else {
    assert.equal(assets.length,4);
    assert.equal((await call('get_timeline')).tracks[0].clips[0].id,'test-shot');
    const args={plan:JSON.stringify({openfilm_plan:1,project,rev,
      ops:[{op:'insert',track:0,at:1,clip:{id:'gemini-check',src:'assets/clip-b.mp4',time:[0,1]}}]})};
    const result=await call('validate_plan',args);
    assert.deepEqual(result.stats.inserted,['gemini-check']);
    if (reviewMode) {
      assert.equal((await call('submit_plan',args)).status,'pending_local_review');
      await until(s=>s.reviewStage==='pending');
      assert.equal((await call('get_timeline')).rev,rev);
      assert.equal((await local('/editor')).status,404);
      assert.ok(!saved.join('').includes('gemini-check'));
    } else {
      await command('openEditor',null,409);
    }
  }
  await until(s=>s.token && s.authenticatedList && Object.values(s.calls).every(v=>v==='ok'));
  if(copyMode){
    assert.equal(redirectSaved,!existing);
    await until(s=>s.phase==='local_review');
    await assert.rejects(fetch(loopback));
    assert.equal(ctl.snapshot().reviewStage,'pending');
    assert.deepEqual(readFileSync(join(copy.folder,'film.html')),readFileSync(join(source,'film.html')));
    const {context}=await launchBrowser(join(copy.paths.data,'test-browser'));
    try{
      const page=await context.newPage();
      await page.goto(app.url);
      await page.getByText('已断开公网 · 本机待审',{exact:true}).waitFor({timeout:8000});
      assert.ok(await page.locator('#editor').isEnabled());
      assert.match(await page.locator('#prompt').textContent(),/大胆重剪/);
      await page.goto(editorUrl);
      const popup=page.locator('.wab-box').filter({hasText:'Gemini 待审方案'});
      await popup.waitFor({timeout:15000});
      assert.match(await popup.innerText(),/只修改本次独立副本/);
      await popup.getByRole('button',{name:'确认并应用',exact:true}).click();
      await until(s=>s.reviewStage==='applied');
      assert.match(readFileSync(join(copy.folder,'film.html'),'utf8'),/gemini-check/);
      assert.doesNotMatch(readFileSync(join(source,'film.html'),'utf8'),/gemini-check/);
    }finally{await context.close();}
  }
  if(!copyMode) await command('stop');
  await until(s=>!s.active);
  assert.equal(ctl.snapshot().phase,'closed');
  await assert.rejects(fetch(loopback));
  for (const secret of [receipt,token,code,redirect,project,verifier]) assert.ok(!saved.join('').includes(secret));
});
