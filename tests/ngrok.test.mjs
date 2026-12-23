import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isVerifiedNgrokBinary, ngrokOrigin, redirectCache, waitForNgrok } from '../src/ngrok.mjs';
import { controller, serve, resumeConnection } from '../src/gemini-assistant.mjs';

const origin = 'https://stable-demo.ngrok-free.dev';
const redirect = 'https://oauth-redirect.googleusercontent.com/r/demo';
const fake = () => Object.assign(new EventEmitter(), {stdout:new PassThrough(),stderr:new PassThrough()});

test('dedicated launcher resumes only the isolated creative mode, once, and cannot forget a live grant',async t=>{
  let runs=0, forgotten=0;
  const worker=fake();
  const ctl=controller((...args)=>{
    assert.deepEqual(args,[true,true,true,'ngrok',false,true]);
    runs++;
    return worker;
  },()=>{},{hasGrants:()=>true,forgetGrants:()=>forgotten++});
  for (const action of ['start','startReview','startTrailer'])
    assert.throws(()=>ctl.command({action,provider:'ngrok',remember:true}));
  assert.throws(()=>ctl.command({action:'startCreative',provider:'cloudflare',remember:true}));
  assert.throws(()=>ctl.command({action:'startCreative',provider:'ngrok',remember:'true'}));
  const app=await serve(ctl,0);
  t.after(()=>{worker.emit('close');return app.close();});
  const page=await (await fetch(app.url)).text();
  await resumeConnection(app.url,page);
  await resumeConnection(app.url,page);
  assert.equal(runs,1);
  const run=ctl.snapshot().run;
  assert.throws(()=>ctl.command({action:'forget',run}));
  worker.emit('message',{type:'status',phase:'oauth_ready',reused:true,mcpUrl:origin+'/mcp',expiresAt:null});
  worker.emit('message',{type:'event',event:{method:'tools/list',outcome:'catalog_only'}});
  assert.equal(ctl.snapshot().token,false);
  worker.emit('message',{type:'event',event:{method:'tools/call',tool:'get_timeline',outcome:'ok'}});
  assert.equal(ctl.snapshot().token,true);
  assert.equal(ctl.snapshot().expires,null);
  worker.emit('message',{type:'status',phase:'closed',reason:'workbench_closed'});
  worker.emit('close');
  assert.throws(()=>ctl.command({action:'forget',run:'stale'}));
  ctl.command({action:'forget',run});
  assert.equal(forgotten,1);
});

test('only a verified ngrok event and dedicated HTTPS origin are usable',async () => {
  const event = url => JSON.stringify({msg:'started tunnel',url});
  for (const url of ['http://stable-demo.ngrok-free.dev',origin+'/path',origin+'.invalid','https://example.com','https://user@stable-demo.ngrok-free.dev'])
    assert.equal(ngrokOrigin(event(url)),null);
  assert.equal(ngrokOrigin(JSON.stringify({url:origin,msg:'error'})),null);
  const child = fake();
  const started = waitForNgrok(child);
  child.stdout.write(event(origin).slice(0,18));
  child.stdout.write(event(origin).slice(18)+'\n');
  assert.equal(await started, origin);
  const denied = fake();
  const error = waitForNgrok(denied);
  denied.stderr.write('secret placeholder ERR_NGROK_4018 sensitive message\n');
  denied.emit('exit',1);
  await assert.rejects(error,{message:'ERR_NGROK_4018'});
  await assert.rejects(waitForNgrok(fake(),5),{message:'ngrok_failed'});
});

test('redirect cache is scoped to the exact fixed host and validated again on load', t => {
  const dir = mkdtempSync(join(tmpdir(),'ngrok-redirect-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cache = redirectCache(dir);
  assert.equal(cache.read(origin),null);
  assert.throws(()=>cache.save(origin,'https://evil.invalid/r/demo'));
  assert.throws(()=>cache.save('https://invalid.example',redirect));
  cache.save(origin,redirect);
  assert.equal(cache.read(origin),redirect);
  const project=redirectCache(dir,'project');
  assert.equal(project.read(origin),null);
  project.save(origin,redirect+'-project');
  assert.equal(project.read(origin),redirect+'-project');
  assert.equal(cache.read(origin),redirect);
  assert.throws(()=>redirectCache(dir,'unknown'));
  assert.equal(cache.read('https://other.ngrok-free.dev'),null);
  writeFileSync(join(dir,'stable-demo.ngrok-free.dev.redirect'),'https://invalid.example/');
  assert.equal(cache.read(origin),null);
});

test('fixed address reuses registration only and never silently switches provider', async () => {
  const child = fake();
  const control = controller((review,trailer,creative,provider,fresh)=>{
    assert.deepEqual([review,trailer,creative,provider,fresh],[true,true,true,'ngrok',false]);
    return child;
  });
  assert.throws(()=>control.command({action:'startCreative',provider:'unknown'}));
  control.command({action:'startCreative',provider:'ngrok'});
  child.emit('message',{type:'status',phase:'oauth_ready',reused:true,mcpUrl:origin+'/mcp'});
  assert.equal(control.snapshot().reused,true);
  assert.equal(control.snapshot().token,false);
  assert.equal(control.snapshot().provider,'ngrok');
  child.emit('message',{type:'status',phase:'closed'});
  child.emit('close');
  await control.close();
  assert.equal(control.snapshot().active,false);
  assert.equal(control.snapshot().url,undefined);
});

test('isVerifiedNgrokBinary accepts official Authenticode-signed ngrok upgrades and rejects unsigned binaries', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ngrok-verify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const signedCandidate = join(dir, 'ngrok-signed.exe');
  const tamperedCandidate = join(dir, 'ngrok-tampered.exe');
  writeFileSync(signedCandidate, 'official-ngrok-v3-signed-payload-' + Date.now());
  writeFileSync(tamperedCandidate, 'unsigned-payload-' + Date.now());

  let sigCalls = 0;
  assert.equal(isVerifiedNgrokBinary(join(dir, 'missing.exe'), { checkSignature: () => true }), false);
  assert.equal(
    isVerifiedNgrokBinary(signedCandidate, { checkSignature: () => { sigCalls++; return true; } }),
    true,
  );
  // Second check hits verifiedDigestCache without invoking PowerShell signature check again
  assert.equal(
    isVerifiedNgrokBinary(signedCandidate, { checkSignature: () => { sigCalls++; return false; } }),
    true,
  );
  assert.equal(sigCalls, 1);

  assert.equal(
    isVerifiedNgrokBinary(tamperedCandidate, { checkSignature: () => { sigCalls++; return false; } }),
    false,
  );
  assert.equal(
    isVerifiedNgrokBinary(tamperedCandidate, { checkSignature: () => { sigCalls++; return true; } }),
    false,
  );
  assert.equal(sigCalls, 2);
});
