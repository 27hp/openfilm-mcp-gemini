import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { currentLocale } from '../src/i18n/node.mjs';
import { importSystemNgrokToken, ngrokSetupStatus, isVerifiedNgrokBinary, ngrokBinaryPath, ngrokOrigin, openNgrokCredentialDialog, redirectCache, saveNgrokDomain, savedNgrokDomain, validateNgrokDomain, verifyMacCodesignNgrok, waitForNgrok } from '../src/ngrok.mjs';
import {
  ensureGrantMasterKey,
  forgetStoredGrantKey,
  hasStoredGrantKey,
} from '../src/platform-secrets.mjs';
import { controller, serve, resumeConnection } from '../src/gemini-assistant.mjs';

const origin = 'https://stable-demo.ngrok-free.dev';
const redirect = 'https://oauth-redirect.googleusercontent.com/r/demo';
const fake = () => Object.assign(new EventEmitter(), {stdout:new PassThrough(),stderr:new PassThrough()});

test('fixed ngrok domain is validated and remembered without storing credentials', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ngrok-domain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(validateNgrokDomain(' My-Stable.ngrok-free.dev '), 'my-stable.ngrok-free.dev');
  assert.equal(validateNgrokDomain('https://my-stable.ngrok-free.dev'), null);
  assert.equal(validateNgrokDomain('my-stable.example.com'), null);
  assert.equal(saveNgrokDomain('My-Stable.ngrok-free.dev', dir), 'my-stable.ngrok-free.dev');
  assert.equal(savedNgrokDomain(dir), 'my-stable.ngrok-free.dev');
});

test('native ngrok setup starts with no credential input and distinguishes save, cancellation and failure', async () => {
  const root = join(tmpdir(), 'native ngrok fixture');
  const expectedEnv = { OPENFILM_LOCALE: currentLocale() };
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (process.env[name] !== undefined) expectedEnv[name] = process.env[name];
  }
  for (const platform of ['win32', 'darwin']) {
    for (const [exitCode, resultCode] of [[0, undefined], [2, 'cancelled'], [1, 'setup_failed'], [null, 'setup_failed']]) {
      const child = Object.assign(new EventEmitter(), { unref() {} });
      const result = openNgrokCredentialDialog({ platform, root, spawnFn: (file, args, options) => {
        assert.deepEqual(args, platform === 'win32'
          ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', join(root, 'scripts', 'configure-ngrok.ps1')]
          : [join(root, 'scripts', 'configure-ngrok-mac.sh'), '--dialog-only']);
        assert.ok(file.endsWith(platform === 'win32' ? 'powershell.exe' : '/bash'));
        assert.deepEqual(options, { cwd: root, windowsHide: true, stdio: 'ignore', env: expectedEnv });
        return child;
      } });
      child.emit('exit', exitCode);
      const status = await result;
      assert.equal(status.ok, exitCode === 0);
      assert.equal(status.code, resultCode);
    }
  }
  const child = Object.assign(new EventEmitter(), { unref() {} });
  const result = openNgrokCredentialDialog({ platform: 'win32', root, spawnFn: () => child });
  child.emit('error', Error('private native diagnostic'));
  const failure = await result;
  assert.equal(failure.code, 'launch_failed');
  assert.doesNotMatch(failure.error, /private native diagnostic/);
});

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

test('macOS ngrok codesign verification and Keychain grant-key lifecycle never expose secrets on argv', t => {
  assert.ok(ngrokBinaryPath({ platform: 'darwin', runtimeDir: '/tmp/rt' }).endsWith('ngrok'));
  assert.ok(ngrokBinaryPath({ platform: 'win32', runtimeDir: 'C:\\rt' }).endsWith('ngrok.exe'));

  // Valid Apple Developer ID signature from ngrok, Inc.
  assert.equal(
    verifyMacCodesignNgrok('/tmp/ngrok', {
      spawnSyncFn: (_cmd, args) => {
        if (args[0] === '--verify') return { status: 0 };
        return {
          status: 0,
          stdout: '',
          stderr: 'Executable=/tmp/ngrok\nAuthority=Developer ID Application: ngrok, Inc. (ABCD123456)\nAuthority=Developer ID Certification Authority\n',
        };
      },
    }),
    true,
  );
  // Tampered or signed by an unrelated entity
  assert.equal(
    verifyMacCodesignNgrok('/tmp/ngrok', {
      spawnSyncFn: (_cmd, args) => (args[0] === '--verify' ? { status: 1 } : { status: 0, stderr: 'Authority=Developer ID Application: ngrok, Inc.' }),
    }),
    false,
  );
  assert.equal(
    verifyMacCodesignNgrok('/tmp/ngrok', {
      spawnSyncFn: (_cmd, args) => (args[0] === '--verify' ? { status: 0 } : { status: 0, stderr: 'Authority=Developer ID Application: Other Corp' }),
    }),
    false,
  );

  // macOS Keychain grant master key lifecycle via `/usr/bin/security -i` private stdin pipe
  const dir = mkdtempSync(join(tmpdir(), 'mac-keychain-grant-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keychainStore = new Map();
  const argvLog = [];
  const mockSecurityExec = (cmd, args, opts = {}) => {
    assert.equal(cmd, '/usr/bin/security');
    argvLog.push(args);
    if (args.length === 1 && args[0] === '-i') {
      const m = /^add-generic-password -U -a "([^"]+)" -s "([^"]+)" -w "([^"]+)"\n$/.exec(opts.input);
      assert.ok(m, 'security -i command must pass secret exclusively over stdin');
      keychainStore.set(`${m[2]}:${m[1]}`, m[3]);
      return Buffer.alloc(0);
    }
    if (args[0] === 'find-generic-password') {
      const account = args[args.indexOf('-a') + 1];
      const service = args[args.indexOf('-s') + 1];
      const secret = keychainStore.get(`${service}:${account}`);
      if (!secret) throw new Error('item not found');
      return Buffer.from(`${secret}\n`, 'ascii');
    }
    if (args[0] === 'delete-generic-password') {
      const account = args[args.indexOf('-a') + 1];
      const service = args[args.indexOf('-s') + 1];
      keychainStore.delete(`${service}:${account}`);
      return Buffer.alloc(0);
    }
    throw new Error('unexpected security call');
  };

  assert.equal(hasStoredGrantKey(dir, { platform: 'darwin' }), false);
  const key1 = ensureGrantMasterKey(dir, { platform: 'darwin', execFn: mockSecurityExec });
  assert.equal(key1.length, 32);
  assert.equal(hasStoredGrantKey(dir, { platform: 'darwin' }), true);
  assert.equal(keychainStore.size, 1);

  // Verify no argv ever contained the 64-char hex secret
  const storedHex = [...keychainStore.values()][0];
  assert.equal(argvLog.some((args) => args.some((a) => a.includes(storedHex))), false, 'secret must never appear in argv');

  // Subsequent load returns the exact same 32-byte key
  const key2 = ensureGrantMasterKey(dir, { platform: 'darwin', execFn: mockSecurityExec });
  assert.deepEqual(key2, key1);

  // forgetStoredGrantKey deletes both the Keychain item and the local marker
  forgetStoredGrantKey(dir, { platform: 'darwin', execFn: mockSecurityExec });
  assert.equal(hasStoredGrantKey(dir, { platform: 'darwin' }), false);
  assert.equal(keychainStore.size, 0);
});

test('system ngrok config detection and encrypted import expose only readiness', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ngrok-system-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const token = 'synthetic_fixture_value_for_ngrok_import';
  const candidate = join(dir, 'ngrok.yml');
  const link = join(dir, 'linked.yml');
  const options = { dir, platform: 'win32', runtimeDir: dir, candidatePaths: [candidate] };
  const targetDir = join(dir, 'config-dir');
  const junction = join(dir, 'junction.yml');
  mkdirSync(targetDir);
  symlinkSync(targetDir, junction, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(ngrokSetupStatus({ ...options, candidatePaths: [junction] }).systemConfigDetected, false);
  for (const content of [
    'authtoken: too-short',
    'authtoken: ' + token + ' extra',
    'agent:\n  nested:\n    authtoken: ' + token,
    'authtoken: ' + token + '\n#' + 'x'.repeat(65536),
  ]) {
    writeFileSync(candidate, content);
    assert.equal(ngrokSetupStatus(options).systemConfigDetected, false);
  }
  writeFileSync(candidate, 'version: "2"\nauthtoken: ' + token + '\n');
  assert.equal(ngrokSetupStatus(options).systemConfigDetected, true);
  try {
    symlinkSync(candidate, link, 'file');
    assert.equal(ngrokSetupStatus({ ...options, candidatePaths: [link] }).systemConfigDetected, false);
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.diagnostic('File symlink creation requires Windows Developer Mode or elevation.');
  }
  writeFileSync(candidate, 'version: 3\nagent:\n  authtoken: "' + token + '" # test\n');
  assert.equal(ngrokSetupStatus(options).systemConfigDetected, true);
  let called = false;
  const sealed = 'ab'.repeat(32);
  const result = importSystemNgrokToken({ ...options, execFn: (_command, args, opts) => {
    called = true;
    assert.ok(opts.input === token && !args.some(arg => arg.includes(token)));
    return sealed;
  } });
  assert.ok(called);
  assert.deepEqual(result, { ok: true });
  assert.equal(readFileSync(join(dir, 'ngrok.dpapi'), 'utf8'), sealed);
  const app = await serve({ snapshot: () => ({ ngrok: ngrokSetupStatus(options) }), close() {} }, 0);
  t.after(() => app.close());
  const page = await (await fetch(app.url)).text();
  const key = page.match(/name="local-key" content="(\w+)"/)[1];
  const response = await fetch(app.url + '/status', { headers: { 'x-local-key': key } });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.ok(!body.includes(token) && !body.includes(JSON.stringify(dir).slice(1, -1)) && !body.includes('ngrok.yml') && !body.includes('binaryPath'));
  assert.equal(JSON.parse(body).ngrok.systemConfigDetected, true);
  assert.equal(JSON.parse(body).ngrok.credentialReady, true);
});
