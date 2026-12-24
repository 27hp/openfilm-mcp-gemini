import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, fork} from 'node:child_process';
import {basename, dirname, join} from 'node:path';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, utimesSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {assertInsideWorkbench, WORKBENCH_ROOT, runtimes, dataPaths} from '../src/config.mjs';
import {startCityCut} from '../src/city-cut.mjs';
import {bindProjectSession, cleanupProjectCopies, prepareProjectCopyAsync, sessionRoot} from '../src/project-copy.mjs';
import {bindProject} from '../src/mcp-project.mjs';
import {inspectStudio} from '../src/studio.mjs';
import {launchBrowser, makeMedia} from './helpers.mjs';
import {authorizeLoopback} from './loopback-client.mjs';
import {EventEmitter} from 'node:events';
import {sampleVideos} from '../src/city-draft.mjs';

async function localPage(url) {
  const html = await (await fetch(url)).text();
  const key = html.match(/name="local-key" content="(\w+)"/)[1];
  const headers = {'x-local-key':key, 'content-type':'application/json', origin:url};
  const snapshot = async () => (await fetch(url+'/status',{headers})).json();
  const command = async (action, value, expected=200) => {
    const {run} = await snapshot();
    const response = await fetch(url+'/control',{method:'POST',headers,body:JSON.stringify({action,value,run})});
    const result = await response.json();
    assert.equal(response.status, expected, result.error);
    return result;
  };
  async function until(matches) {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const state = await snapshot();
      if (matches(state)) return state;
      if (state.phase === 'interrupted' || state.reason === 'error') assert.fail('worker failed: '+state.phase);
      await delay(50);
    }
    assert.fail('timed out in '+(await snapshot()).phase);
  }
  return {command, snapshot, until};
}

test('explicit local project stays offline, previews are opt-in, and discarded reviews can restart', async t=>{
  const root=mkdtempSync(join(WORKBENCH_ROOT,'tests','.tmp','lifetime-'));
  const source=join(root,'竖屏风景');
  const assets=makeMedia(source);
  writeFileSync(join(source,'film.html'),'<html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section><video id="old" src="assets/clip-a.mp4#t=0,1"></video></section></body></html>');
  const ffmpeg=join(runtimes().ffmpegDir,'ffmpeg.exe');
  for (const name of ['clip-b','vertical']) {
    execFileSync(ffmpeg,['-loglevel','error','-y','-i',join(assets,'clip-a.mp4'),'-vf','transpose=1',
      '-preset','ultrafast','-c:a','copy',join(assets,name+'.mp4')],{windowsHide:true});
  }
  let child, args;
  const picker=await startCityCut(0,{project:source,worker(options) {
    args=options;
    child=new EventEmitter();
    return child;
  }});
  t.after(()=>picker.close());
  const assistant=await localPage(picker.assistantUrl);
  const state=await assistant.snapshot();
  assert.equal(state.info.previews,false);
  assert.equal(state.info.clipCount,1);
  assert.equal(state.active,false);
  assert.equal(child,undefined);
  const {folder}=await (await localPage(picker.url)).snapshot();
  const session=await bindProjectSession(basename(dirname(dirname(folder))));
  const {input}=await (await bindProject(folder,session.paths))();
  const images=await sampleVideos(session,input,AbortSignal.timeout(20000));
  assert.equal(images.length,3);
  const size=execFileSync(join(runtimes().ffmpegDir,'ffprobe.exe'),['-loglevel','error','-show_entries',
    'stream=width,height','-of','csv=p=0','-i','pipe:0'],{input:Buffer.from(images[1].data,'base64'),windowsHide:true});
  assert.equal(size.toString().trim(),'540,640');
  for (const previews of [true,false]) {
    await assistant.command('connect',{mix:true,previews,window:'extended'});
    assert.equal(args.includes('--previews'),previews);
    assert.equal(args.includes('--mix'),false,'old form data must not change the editing brief');
    child.emit('message',{type:'review',stage:previews?'discarded':'applied'});
    child.emit('message',{type:'status',phase:'closed'});
    child.emit('close');
    assert.equal((await assistant.snapshot()).canReconnect,previews);
  }
  await assistant.command('connect',{mix:true,previews:false},409);
  await (await localPage(picker.url)).command('finish');
  const reopened=await startCityCut(0,{copyId:basename(session.paths.data)});
  t.after(()=>reopened.close());
  const restored=await (await localPage(reopened.assistantUrl)).snapshot();
  assert.equal(restored.active,false);
  assert.equal(restored.info.previews,false);
  assert.equal(restored.info.autoApply,true);
  assert.equal(restored.info.clipCount,1);
  assert.equal((await (await localPage(reopened.url)).snapshot()).folder,folder);
});

test('project assistant accepts revised briefs, protects local confirmation and supports one-time review',
  {timeout:90000}, async t => {
  const temp = join(WORKBENCH_ROOT,'tests','.tmp');
  mkdirSync(join(temp,'ngrok-runtime'),{recursive:true});
  const root = mkdtempSync(join(temp,'lifetime-'));
  const source = join(root,'北京风景');
  const assets = makeMedia(source);
  mkdirSync(join(source,'.openfilm'));
  writeFileSync(join(source,'.openfilm/id'),'original-city');
  mkdirSync(join(assets,'夜景'));
  execFileSync(join(runtimes().ffmpegDir,'ffmpeg.exe'),[
    '-loglevel','error','-i',join(assets,'clip-b.mp4'),'-an','-c:v','copy',join(assets,'夜景','北京 #夜景#航拍..._0.mp4'),
  ],{windowsHide:true});
  let loopback, currentWorker;
  const picker = await startCityCut(0,{
    selectFolder:async () => source,
    worker(args) {
      assert.ok(args.includes('--previews'));
      assert.ok(!args.includes('--mix'));
      const child = fork(join(WORKBENCH_ROOT,'tests/remember-local-worker.mjs'),args,{
        env:{...process.env,LOCALAPPDATA:root,OPENFILM_CITY_NO_OPEN:'1',MISSING_PROJECT:currentWorker?'0':'1'},
        silent:true,execArgv:[],windowsHide:true,
      });
      child.stdout.resume();
      child.stderr.resume();
      currentWorker = child;
      child.on('message',msg => { if (msg.type === 'loopback') loopback = msg.url; });
      return child;
    },
  });
  t.after(() => picker.close());
  const {context} = await launchBrowser(join(root,'browser'));
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const home = await localPage(picker.url);
  assert.equal((await fetch(picker.url+'/status')).status,403);
  await home.command('prepare',true,409);
  await page.goto(picker.url);
  await page.locator('#choose').click();
  await page.getByText('北京风景',{exact:true}).waitFor();
  await page.locator('#previewAdvanced summary').click();
  assert.equal(await page.locator('#previews').isChecked(),false);
  await page.locator('#previews').check();
  await page.locator('#toggle').click();
  await page.waitForURL(url => url.origin !== picker.url);
  const {folder,url} = await home.snapshot();
  assert.equal(loopback,undefined);
  await home.command('prepare',true,409);
  const paths = dataPaths(dirname(dirname(folder)));
  const session = await bindProjectSession(basename(paths.data));
  const original = readFileSync(join(folder,'film.html'));
  const changedPath = join(folder,'assets','title.png');
  const previous = readFileSync(changedPath);
  const replacement = Buffer.from(previous);
  replacement[0] ^= 1;
  writeFileSync(changedPath,replacement);
  assert.throws(session.verifyInputs,/副本内容发生变化/);
  writeFileSync(changedPath,previous);
  session.verifyInputs();
  const assistant = await localPage(url);
  await assistant.command('pastePlan','{}',409);
  assert.equal(await page.locator('#previews').isChecked(),true);
  assert.equal(await page.locator('#mix').count(),0);
  assert.equal(await page.locator('#copyPrompt').isVisible(),false);
  await page.locator('#continuous').check();
  await page.waitForTimeout(1400);
  assert.equal(await page.locator('#continuous').isChecked(),true);
  assert.equal(await page.locator('#offline').isVisible(),false);
  await page.locator('#toggle').click();
  await assistant.until(s=>s.phase==='awaiting_redirect');
  await page.locator('#guide').filter({hasText:'401'}).waitFor();
  assert.match(await page.locator('#auth').textContent(),/等待 Gemini 完成连接授权/);
  assert.equal((await fetch(loopback+'/project/mcp',{method:'POST'})).status,401);
  const redirect='https://oauth-redirect-test.googleusercontent.com/r/assistant-test';
  const query=new URLSearchParams({client_id:'openfilm-project',redirect_uri:redirect,response_type:'code',
    state:'private-marker',code_challenge_method:'S256',code_challenge:'a'.repeat(43)});
  const hintPage=async params=>{
    const response=await fetch(loopback+'/auth?'+params,{redirect:'error'});
    assert.equal(response.status,409);
    const html=await response.text();
    assert.doesNotMatch(html,/private-marker|aaaaaaa/);
    return html;
  };
  assert.ok((await hintPage(query)).includes('value="'+redirect+'"'));
  for (const extra of ['&client_id=openfilm-project','&redirect_uri='+encodeURIComponent(redirect),
    '&scope=openfilm:synthetic:review','&resource=https://example.test/mcp']) {
    assert.doesNotMatch(await hintPage(query+extra),/googleusercontent|<input/);
  }
  query.set('redirect_uri','https://example.org/r/other');
  assert.doesNotMatch(await hintPage(query),/example.org|<input/);
  assert.equal((await assistant.snapshot()).phase,'awaiting_redirect');
  assert.equal((await assistant.snapshot()).token,false);
  await assistant.command('redirect',redirect);
  const first = await assistant.until(s => s.phase === 'oauth_ready');
  await page.locator('#guide').filter({hasText:'Ctrl+R'}).waitFor();
  assert.match(await page.locator('#guide').textContent(),/首次添加.*Next/);
  assert.doesNotMatch(await page.locator('#guide').textContent(),/重新关联/);
  assert.equal(first.previewCount,3);
  assert.equal(first.remember,true);
  assert.equal(first.expires,null);
  const client=await authorizeLoopback({loopback,canonical:'https://example.test',clientId:'openfilm-project',
    endpoint:'/project/mcp',redirect,...assistant});
  const tool=async(name,args={})=>{
    const res=await client.rpc('tools/call',{name,arguments:args});
    return res.structuredContent ?? JSON.parse(res.content[0].text);
  };
  const brief=await tool('get_project_summary');
  assert.equal(brief.mixTarget,undefined);
  assert.equal((await tool('get_timeline')).rev,brief.rev);
  const shots=brief.assets.filter(a=>a.kind==='video');
  const plan12=JSON.stringify({openfilm_plan:1,project:brief.project,rev:brief.rev,summary:'12 秒风景混剪',
    ops:shots.map((a,i)=>({op:'insert',clip:{id:'view'+i,src:a.id,time:[0,4]},at:i*4,[i?'track':'newTrack']:0}))});
  const validated=await tool('validate_plan',{plan:plan12});
  assert.equal(validated.ok,true,JSON.stringify(validated.errors));
  assert.equal(validated.stats.duration,12);
  assert.equal((await tool('submit_plan',{plan:plan12})).status,'pending_local_review');
  await page.locator('#editor:enabled').waitFor();
  assert.match(await page.locator('#reviewState').textContent(),/请打开副本确认/);
  const editor=await context.newPage();
  await editor.goto(session.editorUrl);
  const oldDialog=editor.locator('.wab-box').filter({hasText:'预计成片 12 秒'});
  await oldDialog.waitFor();
  const revised=JSON.stringify({openfilm_plan:1,project:brief.project,rev:brief.rev,summary:'改成竖屏，只留一个静音镜头',
    ops:[{op:'stage',w:1080,h:1920},{op:'insert',newTrack:0,at:0,clip:{id:'only',src:shots[0].id,time:[0,3.5],volume:0}}]});
  assert.equal((await tool('submit_plan',{plan:revised})).ok,false);
  assert.equal((await tool('validate_plan',{plan:revised})).stats.duration,3.5);
  assert.equal((await tool('submit_plan',{plan:revised})).replacedPending,true);
  assert.equal((await tool('submit_plan',{plan:plan12})).ok,false);
  await oldDialog.getByRole('button',{name:'确认并应用',exact:true}).click();
  const revisedDialog=editor.locator('.wab-box').filter({hasText:'预计成片 3.5 秒'});
  await revisedDialog.waitFor();
  assert.deepEqual(readFileSync(join(folder,'film.html')),original);
  await revisedDialog.getByRole('button',{name:'丢弃方案',exact:true}).click();
  await assistant.until(s=>s.reviewStage==='discarded');
  assert.equal((await tool('get_timeline')).rev,brief.rev);
  await editor.close();
  assert.deepEqual(readFileSync(join(folder,'film.html')),original);
  const previousLoopback = loopback;
  await assistant.command('stop');
  await assistant.until(s => !s.active);
  await assert.rejects(fetch(previousLoopback));
  await assistant.command('connect',{continuous:false});
  const ready = await assistant.until(s => s.phase === 'oauth_ready');
  assert.notEqual(first.run,ready.run);
  assert.equal(ready.token,false);
  assert.equal(ready.remember,false);
  assert.equal(ready.previewCount,3);
  await home.command('finish',null,409);
  const {rpc, refresh, expiresIn} = await authorizeLoopback({
    loopback,canonical:'https://example.test',clientId:'openfilm-project',endpoint:'/project/mcp',
    redirect:'https://oauth-redirect-test.googleusercontent.com/r/project-test', ...assistant,
  });
  assert.ok(expiresIn > 7140 && expiresIn <= 7200);
  await assistant.until(s => s.token && !s.authenticatedList);
  await page.locator('#toolsReady').filter({hasText:'待同步'}).waitFor();
  assert.equal(await page.locator('#toolsReady').getAttribute('class'),'warn');
  assert.doesNotMatch(await page.locator('#three p').first().textContent(),/Sync schema/);
  assert.doesNotMatch(await page.locator('#guide').textContent(),/Sync schema/);
  assert.doesNotMatch(await page.locator('#auth').textContent(),/Sync schema/);
  const {tools} = await rpc('tools/list',{});
  assert.deepEqual(tools.map(tool=>tool.name),['get_project_summary','get_timeline','validate_plan','submit_plan']);
  assert.doesNotMatch(JSON.stringify(tools),/openfilm_new/);
  await assistant.until(s => s.authenticatedList);
  await page.locator('#toolsReady').filter({hasText:'已同步'}).waitFor();
  assert.equal(await page.locator('#toolsReady').getAttribute('class'),'good');
  assert.match(await page.locator('#three p').first().textContent(),/选中 @OpenFilmCut，直接描述想要的效果/);
  const call = (name, args={}) => rpc('tools/call',{name,arguments:args});
  const summary = await call('get_project_summary');
  assert.equal(summary.structuredContent,undefined);
  const {project, rev, preview, assets: summaryAssets} = JSON.parse(summary.content[0].text);
  const videos = summaryAssets.filter(asset=>asset.kind==='video');
  assert.equal(project,session.projectId);
  assert.notEqual(project,'original-city');
  assert.equal(videos.length,3);
  assert.deepEqual(preview.map(item=>item.asset),videos.map(asset=>asset.id));
  assert.equal(summary.content.length,4);
  for (const image of summary.content.slice(1)) {
    assert.equal(image.type,'image');
    assert.equal(image.mimeType,'image/jpeg');
    assert.equal(Buffer.from(image.data,'base64').readUInt16BE(),0xffd8);
  }
  const [a,b] = videos.filter(asset=>asset.audioSeconds>0);
  const silent = videos.find(asset=>asset.audioSeconds===0);
  assert.equal(silent.path,'assets/夜景/北京 #夜景#航拍..._0.mp4');
  assert.equal(silent.dur,6);
  assert.equal(a.w,640);
  const timeline = await call('get_timeline');
  assert.equal(timeline.content.length,1);
  assert.deepEqual(timeline.structuredContent.tracks,[]);
  await new Promise(resolve => {
    const advanced = message => {
      if (message.type !== 'advanced') return;
      currentWorker.off('message',advanced);
      resolve();
    };
    currentWorker.on('message',advanced);
    currentWorker.send({type:'advance119min'});
  });
  assert.equal((await call('get_timeline')).structuredContent.rev,rev);
  const remaining=await refresh();
  assert.ok(remaining>0 && remaining<=60,'refresh cannot extend the original deadline');
  await assistant.until(s=>s.token);
  const insert = (id,asset,time,at,track,props) => ({
    op:'insert',clip:{id,src:asset.id,time,...props},at,[at===0?'newTrack':'track']:track,
  });
  const plan = {openfilm_plan:1,project,rev,summary:'三段视频与独立原声',ops:[
    insert('shot1',a,[0,4],0,0,{volume:0,speed:2}),
    insert('shot2',b,[1,5],2,0,{volume:0}),
    insert('shot3',silent,[0,4],6,0,{volume:0}),
    insert('audio1',a,[0,5],0,1,{sound:true}),
    insert('audio2',b,[0,5],5,1,{sound:true}),
  ]};
  const send = async (name, value=plan) => (await call(name,{plan:JSON.stringify(value)})).structuredContent;
  assert.equal((await send('submit_plan')).ok,false);
  for (const [op, message] of [
    [{...plan.ops[0],volume:0}, /clip 内/],
    [{...plan.ops[0],newTrack:true}, /整数轨号/],
    [{...plan.ops[0],clip:{...plan.ops[0].clip,id:'镜头'}}, /英文字母/],
    [{op:'stage',width:1920,height:1080}, /w、h/],
  ]) assert.match((await send('validate_plan',{...plan,ops:[op]})).errors[0],message);
  const invalid = structuredClone(plan);
  invalid.ops[3].clip.src = silent.id;
  assert.match((await send('validate_plan',invalid)).errors.join(' '),/没有音轨/);
  assert.equal((await send('validate_plan',{...plan,rev:'old'})).ok,false);
  const portrait = structuredClone(plan);
  portrait.ops.push({op:'stage',w:1080,h:1920});
  assert.equal((await send('validate_plan',portrait)).ok,true);
  const noAudio = structuredClone(plan);
  noAudio.ops.pop();
  assert.equal((await send('validate_plan',noAudio)).ok,true);
  const short = structuredClone(plan);
  short.ops[2].clip.time[1] = 3;
  assert.equal((await send('validate_plan',short)).ok,true);
  const missing = structuredClone(plan);
  missing.ops[2].clip.src = a.id;
  assert.equal((await send('validate_plan',missing)).ok,true);
  const result = await send('validate_plan');
  assert.equal(result.ok,true,JSON.stringify(result.errors));
  assert.equal(result.stats.duration,10);
  assert.equal((await send('submit_plan',invalid)).ok,false);
  const pending = await send('submit_plan');
  assert.equal(pending.status,'pending_local_review');
  assert.equal((await send('submit_plan')).fingerprint,pending.fingerprint);
  currentWorker.send({type:'dropTestTunnel'});
  assert.equal(readdirSync(paths.library).length,1);
  const review = await assistant.until(s=>s.phase==='local_review');
  assert.deepEqual(Object.values(review.calls),['ok','ok','ok','ok']);
  await assert.rejects(fetch(loopback));
  assert.deepEqual(readFileSync(join(folder,'film.html')),original);
  await page.goto(session.editorUrl);
  const dialog = page.locator('.wab-box').filter({hasText:'Gemini 待审方案'});
  await dialog.waitFor();
  assert.match(await dialog.innerText(),/预计成片 10 秒/);
  await dialog.getByRole('button',{name:'确认并应用',exact:true}).click();
  await assistant.until(s=>s.reviewStage==='applied');
  const {input} = await (await bindProject(folder,paths))();
  const [video,audio] = input.film.tracks;
  assert.equal(video.clips[2].src,silent.path);
  assert.match(readFileSync(join(folder,'film.html'),'utf8'),/%23夜景%23航拍/);
  assert.deepEqual(video.clips.map(c=>c.at ?? 0),[0,2,6]);
  assert.ok(video.clips.every(c=>c.volume===0));
  assert.deepEqual(audio.clips.map(c=>[c.at ?? 0,c.sound]),[[0,true],[5,true]]);
  assert.deepEqual(video.clips.map(c=>c.time),[[0,4],[1,5],[0,4]]);
  assert.equal(video.clips[0].speed,2);
  assert.deepEqual(audio.clips.map(c=>c.time),[[0,5],[0,5]]);
  assert.equal(existsSync(join(source,'film.html')),false);
  await assistant.until(s=>!s.active);
  await home.command('finish');
  assert.equal((await inspectStudio(paths)).running,false);
  assert.ok(existsSync(join(folder,'film.html')));
});

test('linked assets root reports only the project-relative directory', async t => {
  const tmp = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(tmp, { recursive: true });
  const root = mkdtempSync(join(tmp, 'linked-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'project');
  const external = join(root, 'private-originals');
  mkdirSync(source);
  mkdirSync(external);
  writeFileSync(join(source, 'film.html'), '<html></html>');
  symlinkSync(external, join(source, 'assets'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(prepareProjectCopyAsync(source), {
    message: '工程中的「assets」是符号链接或目录联接。请将其替换为普通文件或实际目录后重试。',
  });
});

async function checkImportAlerts(page, source, external, submit) {
  const dir = join(source, 'assets', '镜头');
  mkdirSync(dir);
  const alert = page.locator('#error');
  async function blocked(message) {
    await submit();
    await alert.waitFor();
    assert.equal(await alert.innerText(), message);
  }
  const link = join(source, 'scenes');
  symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  await blocked('工程中的「scenes」是符号链接或目录联接。请将其替换为普通文件或实际目录后重试。');
  unlinkSync(link);
  const dotDir = join(dir, '.cache');
  mkdirSync(dotDir);
  await blocked('工程含链接或隐藏素材。工程中的「assets/镜头/.cache」是以点号开头的隐藏目录。请确认工程是否需要它，确认无用后将其移出工程再重试。');
  rmSync(dotDir, { recursive: true });
  const marker = join(dir, '.gitkeep');
  writeFileSync(marker, 'non-empty');
  await blocked('工程含链接或隐藏素材。工程中的「assets/镜头/.gitkeep」是以点号开头的隐藏文件。请确认工程是否需要它，确认无用后将其移出工程再重试。');
  // Leave the ordinary empty marker in place for the successful retry.
  writeFileSync(marker, '');
}

test('picker page supports pasting folder or film.html path directly without opening system dialog', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(WORKBENCH_ROOT, 'tests', '.tmp', 'direct-path-'));
  const projA = join(root, '粘贴路径工程A');
  const projB = join(root, '一步准备工程B');
  for (const dir of [projA, projB]) {
    makeMedia(dir);
    writeFileSync(join(dir, 'film.html'), '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>');
  }
  const notAProject = join(root, '普通空文件夹');
  mkdirSync(notAProject);

  let dialogCalled = 0;
  let createdCopyRoot = null;
  let context;
  const picker = await startCityCut(0, {
    selectFolder: async () => { dialogCalled++; return projA; },
    projectsRoot: root,
    worker: () => new EventEmitter(),
  });
  t.after(async () => {
    await context?.close();
    await picker.close();
    const { rmSync } = await import('node:fs');
    if (createdCopyRoot) {
      rmSync(createdCopyRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  ({ context } = await launchBrowser(join(root, 'browser')));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  await page.goto(picker.url);
  assert.equal(await page.locator('#toggle').isDisabled(), true);
  await page.locator('#projectsBox').waitFor();
  const cardNames = await page.locator('.project-card b').allTextContents();
  assert.deepEqual([...cardNames].sort(), ['一步准备工程B', '粘贴路径工程A'].sort());

  // Invalid / non-OpenFilm folder shows clear Chinese validation error and resists browser-extension `#error` CSS squishing
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('#error { width: 28px; height: 24px; display: inline-block; position: absolute; }');
    document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets];
  });
  await page.locator('#folderInput').fill(notAProject);
  await page.locator('#applyPath').click();
  await page.locator('#error').filter({ hasText: '不是已保存的 OpenFilm 工程' }).waitFor();
  const errBox = await page.locator('#error').boundingBox();
  assert.ok(errBox && errBox.width > 350, 'alert banner must remain full-width even under conflicting extension #error CSS');

  await checkImportAlerts(page, projB, notAProject, async () => {
    await page.locator('#folderInput').fill(projB);
    await page.locator('#toggle').click();
  });

  // Pasting quoted path to film.html resolves parent folder on Enter / 确认路径
  await page.locator('#folderInput').fill(`"${join(projA, 'film.html')}"`);
  await page.locator('#folderInput').press('Enter');
  await page.locator('#name').filter({ hasText: '粘贴路径工程A' }).waitFor();
  assert.equal(await page.locator('#folderInput').inputValue(), projA);
  assert.equal(await page.locator('#toggle').isEnabled(), true);

  // Overwriting input with projB and clicking `#toggle` prepares projB directly in ONE click!
  await page.locator('#folderInput').fill(projB);
  await page.locator('#toggle').click();
  await page.waitForURL((url) => url.origin !== picker.url);
  await page.locator('#title').filter({ hasText: '一步准备工程B' }).waitFor();
  assert.equal(dialogCalled, 0, 'direct path input must not invoke system folder dialog');

  // Switch back to picker and paste the existing `data/sessions/review-xxxxxx/Projects/...` copy path directly:
  // instead of rejecting it, the picker must recognize and reopen that exact existing copy without duplicating it!
  const pickerClient = await localPage(picker.url);
  const { folder: existingCopyFolder } = await pickerClient.snapshot();
  createdCopyRoot = dirname(dirname(existingCopyFolder));
  await pickerClient.command('switch');
  await page.goto(picker.url);
  await page.locator('#folderInput').fill(existingCopyFolder);
  await page.locator('#applyPath').click();
  await page.locator('#name').filter({ hasText: '一步准备工程B（已有副本）' }).waitFor();
  await page.locator('#toggle').click();
  await page.waitForURL((url) => url.origin !== picker.url);
  assert.equal((await pickerClient.snapshot()).folder, existingCopyFolder, 'must reuse existing copy folder instead of creating a nested copy');

  // Simulate an orphaned Studio left running after an old cmd.exe window was closed (dead PID in assistant-owner.json):
  // opening a fresh `startCityCut({ copyId })` must adopt the running Studio instead of locking out with "此副本已经打开"!
  const copyId = basename(createdCopyRoot);
  writeFileSync(join(createdCopyRoot, 'assistant-owner.json'), JSON.stringify({ pid: 99999999 }));
  const adopted = await startCityCut(0, { copyId, worker: () => new EventEmitter() });
  try {
    assert.equal((await (await localPage(adopted.url)).snapshot()).folder, existingCopyFolder);
  } finally {
    await adopted.close();
  }
});

test('picker quitWorkbench closes the listener and invokes the background exit callback', { timeout: 30000 }, async (t) => {
  let quitCalled = false;
  const picker = await startCityCut(0, { projectsRoot: '', onQuit: () => { quitCalled = true; } });
  t.after(() => picker.close().catch(() => {}));
  const client = await localPage(picker.url);
  await client.command('quitWorkbench');
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try { await fetch(picker.url); } catch { break; }
    await delay(100);
  }
  assert.equal(quitCalled, true);
  await assert.rejects(fetch(picker.url));
});

test('project card opens an assistant that exports the current cut, saves a separate project and exits', { timeout: 90000 }, async (t) => {
  const tmp = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(tmp, { recursive: true });
  const root = mkdtempSync(join(tmp, 'workflow-'));
  const library = join(root, 'Projects');
  const source = join(library, '风景');
  makeMedia(source);
  const film = '<!doctype html><html><head><meta name="viewport" content="width=640, height=360"></head><body><section><video id="clip" src="assets/clip-a.mp4#t=0,2"></video></section></body></html>';
  writeFileSync(join(source, 'film.html'), film);
  let context, picker, copyRoot;
  const opened = [];
  t.after(async () => {
    await context?.close();
    await picker?.close();
    if (copyRoot) rmSync(assertInsideWorkbench({ data: sessionRoot }, copyRoot), { recursive: true, force: true });
    rmSync(assertInsideWorkbench({ data: tmp }, root), { recursive: true, force: true });
  });
  picker = await startCityCut(0, {
    projectsRoot: library,
    worker: () => new EventEmitter(),
    openFolder: (dir) => { opened.push(dir); return { ok: true }; },
  });
  ({ context } = await launchBrowser(join(root, 'browser'), {
    executablePath: process.env.OPENFILM_TEST_EDGE,
    viewport: { width: 560, height: 920 },
  }));
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(picker.url);
  const external = join(root, 'private-originals');
  mkdirSync(external);
  const clickCard = () => page.getByRole('button', { name: /风景/ }).click();
  await checkImportAlerts(page, source, external, clickCard);
  await clickCard();
  await page.locator('#title').filter({ hasText: '风景' }).waitFor();
  const pickerClient = await localPage(picker.url);
  const { folder: copyFolder } = await pickerClient.snapshot();
  copyRoot = dirname(dirname(copyFolder));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.locator('#exportPreviewSheet').click();
  await page.locator('#previewSheetStatus').filter({ hasText: /已导出当前成片画面拼图/ }).waitFor({ timeout: 45000 });
  const preview = join(copyFolder, '.openfilm', 'preview', 'preview-sheet.png');
  assert.equal(readFileSync(preview).subarray(1, 4).toString(), 'PNG');
  assert.deepEqual(opened, [dirname(preview)]);

  await page.locator('#saveAsProject').click();
  await page.locator('#saveProjectState').filter({ hasText: /已另存为正式工程/ }).waitFor();
  const saved = join(library, '风景-剪辑版');
  assert.equal(readFileSync(join(source, 'film.html'), 'utf8'), film);
  assert.deepEqual(readFileSync(join(saved, 'film.html')), readFileSync(join(copyFolder, 'film.html')));
  assert.equal(existsSync(join(saved, '.openfilm', 'preview')), false);
  assert.ok(existsSync(join(saved, 'assets', 'clip-a.mp4')));
  assert.deepEqual(pageErrors, []);

  page.once('dialog', dialog => void dialog.accept());
  await page.locator('#quitWorkbench').click();
  await page.locator('#status').filter({ hasText: /退出/ }).waitFor();
  await picker.close();
  assert.equal((await inspectStudio(dataPaths(copyRoot))).running, false);
  await assert.rejects(fetch(picker.url));
});

test('copy reports byte progress and cleanup protects owners and remembered copies', async (t) => {
  const tmp = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(tmp, { recursive: true });
  const source = mkdtempSync(join(tmp, 'copy-progress-'));
  const roots = [];
  t.after(() => {
    for (const path of roots) rmSync(assertInsideWorkbench({ data: sessionRoot }, path), { recursive: true, force: true });
    rmSync(assertInsideWorkbench({ data: tmp }, source), { recursive: true, force: true });
  });
  const film = '<!doctype html><html><body></body></html>';
  writeFileSync(join(source, 'film.html'), film);
  const progress = [];
  const older = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  for (let index = 0; index < 3; index++) {
    const copy = await prepareProjectCopyAsync(source, index === 0 ? { onProgress: event => progress.push(event) } : {});
    roots.push(copy.paths.data);
    if (index === 0) writeFileSync(join(copy.paths.data, 'assistant-owner.json'), JSON.stringify({ pid: process.pid }));
    utimesSync(copy.paths.data, older, older);
  }
  const [owned, remembered, unused] = roots.map(path => basename(path));
  assert.equal(progress[0].copiedBytes, 0);
  assert.equal(progress.at(-1).copiedBytes, Buffer.byteLength(film));
  assert.equal(progress.at(-1).done, progress.at(-1).total);
  const result = await cleanupProjectCopies({ onlyIds: [owned, remembered, unused], rememberedId: remembered });
  assert.deepEqual(result.deletedIds, [unused]);
  assert.ok(result.kept.some(item => item.id === owned && item.reason === 'live-owner'));
  assert.ok(result.kept.some(item => item.id === remembered && item.reason === 'remembered'));
});
