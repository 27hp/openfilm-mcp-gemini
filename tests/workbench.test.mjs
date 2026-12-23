// Unit tests of the launcher's building blocks: environment isolation, paths, port choice, plugin sync/authorisation,
// and that a Studio which is not the workbench's own is never signalled.
//   node --test tests/workbench.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_OPENFILM_VERSIONS, OPENFILM_DIR, assertInsideWorkbench, buildEnv, dataPaths,
  defaultOpenfilmDir, isInside, readOpenfilmVersion, runtimes, workbenchSettingsDir,
} from '../src/config.mjs';
import { resolveDesktopAppTarget } from '../src/desktop-target.mjs';
import { blockFree, choosePort, portFree } from '../src/ports.mjs';
import { ensurePluginAllowed, pluginState, syncPlugin, treeHash } from '../src/plugin.mjs';
import { homeTag, inspectStudio, stopStudio } from '../src/studio.mjs';
import { detectWindowsDefaultBrowser, openBrowser } from '../src/browser.mjs';
import { safeFilmSrc } from '../src/mcp-project.mjs';

const temp = (prefix) => mkdtempSync(join(tmpdir(), `ofwb-${prefix}-`));

test('A supported OpenFilm version is installed where the workbench expects it', () => {
  assert.ok(SUPPORTED_OPENFILM_VERSIONS.includes(readOpenfilmVersion()), `at ${OPENFILM_DIR}`);
  const rt = runtimes();
  assert.ok(rt.ffmpegDir, 'bundled ffmpeg');
  assert.ok(rt.node, 'bundled node');
  assert.ok(rt.playwrightDir, 'bundled headless browser');
});

test('buildEnv strips inherited OPENFILM_* variables and points every path into the workbench data folder', () => {
  const paths = dataPaths(join(temp('env'), 'data'));
  const env = buildEnv({
    data: paths,
    port: 4797,
    base: {
      PATH: 'C:\\Windows\\System32', FOO: 'bar',
      OPENFILM_HOME: 'C:\\Users\\me\\.openfilm', OPENFILM_SHARED_HOME: 'C:\\Users\\me\\.openfilm',
      OPENFILM_LIBRARY: 'C:\\Users\\me\\Videos\\OpenFilm\\Projects', OPENFILM_SKILLS: 'C:\\Users\\me\\Videos\\OpenFilm\\Skills',
      OPENFILM_EXPORTS: 'C:\\Users\\me\\Desktop', OPENFILM_API_KEY: 'secret', openfilm_studio_port: '4747',
    },
  });
  assert.equal(env.FOO, 'bar');
  assert.equal(env.OPENFILM_API_KEY, undefined);
  assert.equal(env.OPENFILM_HOME, paths.home);
  assert.equal(env.OPENFILM_SHARED_HOME, paths.home);
  assert.equal(env.OPENFILM_LIBRARY, paths.library);
  assert.equal(env.OPENFILM_SKILLS, paths.skills);
  assert.equal(env.OPENFILM_SAVED, paths.saved);
  assert.equal(env.OPENFILM_EXPORTS, paths.exports);
  assert.equal(env.OPENFILM_TRASH_DIR, paths.trash);
  assert.equal(env.OPENFILM_STUDIO_PORT, '4797');
  assert.equal(env.OPENFILM_NO_BROWSER, '1');
  assert.equal(env.OPENFILM_NO_STATS, '1');
  assert.equal(env.OPENFILM_NO_UPDATE_CHECK, '1');
  for (const key of ['OPENFILM_HOME', 'OPENFILM_SHARED_HOME', 'OPENFILM_LIBRARY', 'OPENFILM_SKILLS', 'OPENFILM_SAVED', 'OPENFILM_EXPORTS', 'OPENFILM_TRASH_DIR']) {
    assert.ok(isInside(paths.data, env[key]), `${key} stays inside the data folder`);
  }
  assert.ok(env.PATH.includes('ffmpeg'), 'bundled ffmpeg is first on PATH');
  assert.ok(env.PLAYWRIGHT_BROWSERS_PATH.includes('ms-playwright'), 'bundled headless browser is named');
  assert.ok(env.OPENFILM_NODE.endsWith(process.platform === 'win32' ? 'node.exe' : 'node'), 'bundled Node is named');
  assert.doesNotMatch(JSON.stringify(env), /me\\\.openfilm|Videos\\\\OpenFilm/);
});

test('path guard refuses anything outside the workbench data folder', () => {
  const paths = dataPaths(join(temp('guard'), 'data'));
  assert.equal(assertInsideWorkbench(paths, join(paths.skills, 'web-ai-bridge')), resolve(paths.skills, 'web-ai-bridge'));
  assert.throws(() => assertInsideWorkbench(paths, join(paths.data, '..', 'outside')), /不在工作台数据目录内/);
  assert.throws(() => assertInsideWorkbench(paths, 'C:\\Users\\me\\Videos\\OpenFilm\\Skills\\web-ai-bridge'), /不在工作台数据目录内/);
  assert.equal(isInside(paths.data, paths.data), true);
  assert.equal(isInside(paths.data, paths.data + '-other'), false);
});

test('plugin sync copies the workbench plugin once, then only when its content changes', () => {
  const paths = dataPaths(join(temp('plugin'), 'data'));
  const src = join(temp('src'), 'web-ai-bridge');
  cpSync(fileURLToPath(new URL('../plugin/web-ai-bridge', import.meta.url)), src, { recursive: true });
  const first = syncPlugin(paths, src);
  assert.equal(first.changed, true);
  assert.ok(existsSync(join(paths.skills, 'web-ai-bridge', 'plugin.json')));
  assert.ok(existsSync(join(paths.skills, 'web-ai-bridge', 'core', 'bridge.mjs')));
  assert.equal(syncPlugin(paths, src).changed, false, 'same content: no rewrite');
  writeFileSync(join(src, 'ui.js'), `${readFileSync(join(src, 'ui.js'), 'utf8')}\n// changed\n`);
  const third = syncPlugin(paths, src);
  assert.equal(third.changed, true);
  assert.notEqual(third.hash, first.hash);
  assert.match(readFileSync(join(paths.skills, 'web-ai-bridge', 'ui.js'), 'utf8'), /\/\/ changed/);
  assert.equal(treeHash(join(paths.skills, 'web-ai-bridge')), third.hash);
});

test('plugin authorisation seeds only the workbench prefs.json and preserves other keys', () => {
  const paths = dataPaths(join(temp('prefs'), 'data'));
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(join(paths.home, 'prefs.json'), JSON.stringify({ theme: 'dark', pluginRuns: ['local/other-plugin'], pluginWrites: [] }));
  const first = ensurePluginAllowed(paths);
  assert.equal(first.changed, true);
  const prefs = JSON.parse(readFileSync(join(paths.home, 'prefs.json'), 'utf8'));
  assert.equal(prefs.theme, 'dark');
  assert.deepEqual(prefs.pluginRuns, ['local/other-plugin', 'local/web-ai-bridge']);
  assert.deepEqual(prefs.pluginWrites, []);
  assert.equal(ensurePluginAllowed(paths).changed, false);
  assert.equal(pluginState(paths).allowed, true);
  /* a fresh data folder: prefs.json is created with just the authorisation */
  const fresh = dataPaths(join(temp('prefs2'), 'data'));
  assert.equal(ensurePluginAllowed(fresh).changed, true);
  assert.deepEqual(JSON.parse(readFileSync(join(fresh.home, 'prefs.json'), 'utf8')), { pluginRuns: ['local/web-ai-bridge'] });
});

test('choosePort keeps the preferred block when free, and skips a taken block without touching its listeners', async () => {
  /* a free block for the preferred-port check */
  let free = 0;
  for (let p = 5400; p <= 5600; p += 3) if (await blockFree(p)) { free = p; break; }
  assert.ok(free, 'a free port block for the test');
  assert.equal(await choosePort({ preferred: free }), free);

  /* occupy a whole block (three consecutive ports), as another Studio would */
  let base = 0;
  for (let p = 5450; p <= 5650; p += 3) if (await blockFree(p)) { base = p; break; }
  assert.ok(base, 'a free block to occupy');
  const servers = [];
  for (let i = 0; i < 3; i++) {
    const s = createServer((sock) => sock.end('ok'));
    await new Promise((res, rej) => { s.once('error', rej); s.listen(base + i, '127.0.0.1', res); });
    servers.push(s);
  }
  try {
    assert.equal(await portFree(base), false);
    assert.equal(await blockFree(base), false);
    const picked = await choosePort({ preferred: base });
    assert.notEqual(picked, base);
    assert.ok(picked === 0 || await blockFree(picked), `picked block ${picked} is free`);
    assert.ok(servers.every((s) => s.listening), 'the other listeners were left alone');
    assert.equal(await choosePort({ preferred: base, override: 5690 }), 5690, 'explicit override wins');
  } finally {
    await Promise.all(servers.map((s) => new Promise((res) => s.close(res))));
  }
});

test('openBrowser prefers Chrome on Windows and preserves the complete URL in the fallback', async () => {
  const url = 'http://127.0.0.1:4797/open?key=k&to=%2F';
  const fake = (failFor) => {
    const calls = [];
    const spawnFn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      const ee = new EventEmitter();
      ee.unref = () => {};
      queueMicrotask(() => { if (failFor(cmd)) ee.emit('error', new Error('spawn failed')); else ee.emit('spawn'); });
      return ee;
    };
    return { calls, spawnFn };
  };
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const cmd = 'C:/Windows/System32/cmd.exe';
  const env = { ComSpec: cmd };
  const a = fake((command) => command === chrome);
  const r1 = await openBrowser(url, { platform: 'win32', spawnFn: a.spawnFn, exists: (exe) => exe === chrome, env });
  assert.equal(r1.ok, true);
  assert.equal(r1.command, cmd);
  assert.deepEqual(r1.tried, [chrome, cmd]);
  assert.deepEqual(a.calls[0].args, [url]);
  assert.equal(a.calls[1].opts.windowsVerbatimArguments, true);
  assert.deepEqual(a.calls[1].args.slice(-2), ['""', '"' + url + '"']);
  const b = fake(() => false);
  const r2 = await openBrowser(url, { platform: 'win32', spawnFn: b.spawnFn, exists: () => true, env });
  assert.equal(r2.command, chrome);
  assert.deepEqual(b.calls.map((c) => c.cmd), [chrome]);
  const noChrome = fake(() => false);
  const r3 = await openBrowser(url, { platform: 'win32', spawnFn: noChrome.spawnFn, exists: () => false, env });
  assert.equal(r3.command, cmd);
  /* other platforms */
  const c = fake(() => false);
  assert.equal((await openBrowser(url, { platform: 'darwin', spawnFn: c.spawnFn, exists: () => false })).command, 'open');
  assert.deepEqual(c.calls[0].args, [url]);
  const macChrome = fake(() => false);
  assert.equal((await openBrowser(url, { platform: 'darwin', spawnFn: macChrome.spawnFn, exists: (p) => p === '/Applications/Google Chrome.app' })).command, 'open');
  assert.deepEqual(macChrome.calls[0].args, ['-a', '/Applications/Google Chrome.app', url]);
  assert.equal((await openBrowser(url, { platform: 'linux', spawnFn: c.spawnFn, exists: () => false })).command, 'xdg-open');
});

test('openBrowser respects an Edge default browser and detects the Windows https handler', async () => {
  const url = 'http://127.0.0.1:4797/open?key=k&to=%2F';
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const cmd = 'C:/Windows/System32/cmd.exe';
  const calls = [];
  const spawnFn = (command, args, opts) => {
    calls.push({ command, args, opts });
    const ee = new EventEmitter();
    ee.unref = () => {};
    queueMicrotask(() => ee.emit('spawn'));
    return ee;
  };
  const r = await openBrowser(url, {
    platform: 'win32', spawnFn, exists: (p) => p === edge || p === chrome, env: { ComSpec: cmd }, defaultBrowser: 'edge',
  });
  assert.equal(r.ok, true);
  assert.equal(r.command, edge);
  assert.deepEqual(calls.map((c) => c.command), [edge]);

  const other = [];
  const otherSpawn = (command) => {
    other.push(command);
    const ee = new EventEmitter();
    ee.unref = () => {};
    queueMicrotask(() => ee.emit('spawn'));
    return ee;
  };
  const d = await openBrowser(url, {
    platform: 'win32', spawnFn: otherSpawn, exists: () => true, env: { ComSpec: cmd }, defaultBrowser: 'other',
  });
  assert.equal(d.command, cmd);
  assert.deepEqual(other, [cmd], 'an unknown default handler is tried before forcing Chrome/Edge');

  const reg = (out) => detectWindowsDefaultBrowser({ env: { SystemRoot: 'C:/Windows' }, execFileSyncFn: () => out });
  assert.equal(reg('    ProgId    REG_SZ    MSEdgeHTM\r\n'), 'edge');
  assert.equal(reg('    ProgId    REG_SZ    ChromeHTML\r\n'), 'chrome');
  assert.equal(reg('    ProgId    REG_SZ    FirefoxURL-308046B0AF4A39CB\r\n'), 'firefox');
  assert.equal(reg('    ProgId    REG_SZ    BraveHTML\r\n'), 'other');
  assert.equal(detectWindowsDefaultBrowser({ execFileSyncFn: () => { throw new Error('missing'); } }), null);
});

test('macOS cross-platform paths, runtime bin layout, settings dir, and OpenFilm.app bundle target resolve cleanly', () => {
  const macPkg = '/Applications/OpenFilm.app/Contents/Resources/app.asar.unpacked/node_modules/openfilm';
  assert.equal(defaultOpenfilmDir({ platform: 'darwin', home: '/Users/alice', exists: (p) => p === macPkg }), macPkg);
  const userMacPkg = join('/Users/alice', 'Applications/OpenFilm.app/Contents/Resources/app.asar.unpacked/node_modules/openfilm');
  assert.equal(defaultOpenfilmDir({ platform: 'darwin', home: '/Users/alice', exists: (p) => p === userMacPkg }), userMacPkg);

  assert.equal(
    workbenchSettingsDir({ platform: 'darwin', home: '/Users/alice', env: {} }),
    join('/Users/alice', 'Library', 'Application Support', 'OpenFilmAIWorkbench'),
  );

  const rt = runtimes(macPkg, {
    platform: 'darwin',
    exists: (p) => p.endsWith(join('runtime', 'node', 'bin', 'node'))
      || p.endsWith(join('runtime', 'ffmpeg', 'bin', 'ffmpeg'))
      || p.endsWith(join('runtime', 'ffmpeg', 'bin', 'ffprobe')),
    isDir: (p) => p.endsWith('ms-playwright'),
  });
  assert.ok(rt.node?.endsWith(join('node', 'bin', 'node')));
  assert.ok(rt.ffmpegDir?.endsWith(join('ffmpeg', 'bin')));
  assert.ok(rt.playwrightDir?.endsWith('ms-playwright'));

  const target = resolveDesktopAppTarget({
    platform: 'darwin',
    openfilmDir: macPkg,
    home: '/Users/alice',
    statFn: (p) => (p === '/Applications/OpenFilm.app' || p === join('/Applications/OpenFilm.app', 'Contents', 'MacOS'))
      ? { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false }
      : null,
  });
  assert.deepEqual(target, { platform: 'darwin', bundle: '/Applications/OpenFilm.app' });
});

test('Windows OpenFilm discovery accepts a D: registry install and keeps explicit OPENFILM_DIR first', () => {
  const dPackage = join('D:/Program Files/OpenFilm', 'resources/app.asar.unpacked/node_modules/openfilm');
  assert.equal(defaultOpenfilmDir({
    platform: 'win32',
    env: { ProgramFiles: 'C:/Program Files', LOCALAPPDATA: 'C:/Users/alice/AppData/Local' },
    registryInstallDirs: ['D:/Program Files/OpenFilm'],
    exists: (p) => p === dPackage,
  }), dPackage);
  assert.equal(defaultOpenfilmDir({
    platform: 'win32',
    env: { OPENFILM_DIR: 'E:/Tools/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm' },
    registryInstallDirs: ['D:/Program Files/OpenFilm'],
    exists: () => false,
  }).replace(/\\/g, '/'), 'E:/Tools/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm');
  assert.equal(defaultOpenfilmDir({
    platform: 'win32',
    env: { ProgramFiles: 'C:/Program Files' },
    registryExec: () => 'HKEY_LOCAL_MACHINE\\Software\\...\\{GUID}\\\r\n    DisplayName    REG_SZ    OpenFilm\\\r\n    InstallLocation    REG_EXPAND_SZ    D:\\Program Files\\OpenFilm\\\r\n',
    exists: (p) => p.replace(/\\/g, '/') === 'D:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm',
  }).replace(/\\/g, '/'), 'D:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm');
});

test('film source checks normalize Windows separators and preserve page query strings', () => {
  assert.equal(safeFilmSrc('scenes\\123-title.html?take=wide&id=7'), true);
  assert.equal(safeFilmSrc('assets\\clip.mp4?take=wide'), false);
  assert.equal(safeFilmSrc('C:\\Projects\\123-title.html'), false);
});

test('a Studio that is not this workbench is reported as a conflict and never signalled or deleted', async () => {
  const paths = dataPaths(join(temp('conflict'), 'data'));
  mkdirSync(paths.home, { recursive: true });
  const otherHome = join(temp('other'), 'home');
  const server = createHttpServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ product: 'openfilm-studio', version: '0.5.7', home: homeTag(otherHome), pagesOrigin: 'http://localhost:1' }));
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(paths.home, 'run.json'), JSON.stringify({ pid: 999_999, supervisor: 999_998, origin, key: 'other-key' }));
  try {
    const st = await inspectStudio(paths);
    assert.equal(st.running, false);
    assert.equal(st.conflict, true);
    const r = await stopStudio(paths);
    assert.equal(r.stopped, false);
    assert.equal(r.reason, 'conflict');
    assert.equal(server.listening, true, 'the other Studio was not touched');
    assert.ok(existsSync(join(paths.home, 'run.json')), 'its run.json was not deleted either');
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('a stale run.json (dead port, dead pids) is not "running" and is cleaned up on stop', async () => {
  const paths = dataPaths(join(temp('stale'), 'data'));
  mkdirSync(paths.home, { recursive: true });
  assert.equal((await inspectStudio(paths)).running, false);
  writeFileSync(join(paths.home, 'run.json'), JSON.stringify({ pid: 999_997, supervisor: 999_996, origin: 'http://127.0.0.1:1', key: 'k' }));
  const st = await inspectStudio(paths);
  assert.equal(st.running, false);
  assert.equal(st.stale, true);
  const r = await stopStudio(paths);
  assert.equal(r.stopped, false);
  assert.equal(r.reason, 'not-running');
  assert.equal(existsSync(join(paths.home, 'run.json')), false);
});


test('workbench stop respects native busy status and leaves the Studio running', async (t) => {
  const paths = dataPaths(join(temp('busy'), 'data'));
  mkdirSync(paths.home, { recursive: true });
  let received;
  const server = createHttpServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/health') return res.end(JSON.stringify({ product: 'openfilm-studio', home: homeTag(paths.home) }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(409).end(JSON.stringify({ error: 'export running' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const file = join(paths.home, 'run.json');
  writeFileSync(file, JSON.stringify({ origin, key: 'test-key' }));
  assert.equal((await stopStudio(paths)).reason, 'busy');
  assert.deepEqual(received, { whenIdle: true });
  assert.equal((await inspectStudio(paths)).running, true);
  assert.ok(existsSync(file));
});
