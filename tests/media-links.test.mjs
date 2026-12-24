import assert from 'node:assert/strict';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { bindDesktopProject, createAutoApplier, prepareAutoApplyProject } from '../src/auto-apply.mjs';
import { sampleVideos } from '../src/city-draft.mjs';
import { resolveProjectFolder, startCityCut } from '../src/city-cut.mjs';
import { assertInsideWorkbench, OPENFILM_DIR, WORKBENCH_ROOT } from '../src/config.mjs';
import { saveCopyAsProject } from '../src/desktop-copy.mjs';
import { generateProjectKeyframes } from '../src/keyframes.mjs';
import { startLocalMcp } from '../src/mcp-local.mjs';
import { callProjectTool } from '../src/mcp-project.mjs';
import { MEDIA_LINKS, projectMedia } from '../src/media-links.mjs';
import { generatePreviewSheet } from '../src/preview-sheet.mjs';
import { cleanupProjectCopies, digest, prepareProjectCopy, prepareProjectCopyAsync, projectCopyInfo, sessionRoot } from '../src/project-copy.mjs';
import { createCreativeCheck } from '../src/trailer-check.mjs';
import { launchBrowser, makeMedia, runLauncher } from './helpers.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
const ref = (name, to, directory = false) => ({ name, to, directory, added: 123456 });
const film = path => '<!doctype html><html><head><meta name="viewport" content="width=640, height=360"></head><body><section><video id="shot" src="' + path + '#t=0,2"></video></section></body></html>';
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const remove = (root, path) => rmSync(assertInsideWorkbench({ data: root }, path), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });

function setup(t) {
  mkdirSync(temp, { recursive: true });
  const root = mkdtempSync(join(temp, 'linked-media-'));
  const source = join(root, '外链剪辑');
  const external = join(root, 'private-originals');
  const home = join(root, 'native-home');
  const previous = { OPENFILM_HOME: process.env.OPENFILM_HOME, OPENFILM_DESKTOP_HOME: process.env.OPENFILM_DESKTOP_HOME };
  process.env.OPENFILM_HOME = home;
  process.env.OPENFILM_DESKTOP_HOME = 'none';
  t.after(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    remove(temp, root);
  });
  put(join(home, 'links.json'), JSON.stringify({ places: [external] }));
  return { root, source, external, home };
}

test('native linked media survives copy, MCP validation, edits, previews, save, undo and cleanup', { timeout: 120000 }, async t => {
  const { root, source, external, home } = setup(t);
  const originals = makeMedia(external);
  const video = join(originals, 'clip-a.mp4');
  const other = join(originals, 'clip-b.mp4');
  const name = 'assets/镜头/海边 #1.mp4';
  const entries = [ref(name, video), ref('assets/配乐.mp3', join(originals, 'music.mp3'))];
  put(join(source, MEDIA_LINKS), JSON.stringify(entries));
  put(join(source, 'film.html'), film('assets/镜头/海边%20%231.mp4'));
  put(join(source, 'shared', 'labels.js'), '/* ' + video + ' */');
  const sourceFiles = [video, other, entries[1].to, join(source, MEDIA_LINKS), join(source, 'film.html'), join(home, 'links.json')];
  const fingerprint = () => sourceFiles.map(path => [digest(path), statSync(path).mtimeMs]);
  const before = fingerprint();
  const copy = await prepareProjectCopyAsync(source);
  const id = basename(copy.paths.data);
  let started = false, applier, server;
  t.after(async () => {
    server?.close();
    await applier?.close();
    if (started) runLauncher(['stop'], { data: copy.paths.data });
    remove(sessionRoot, copy.paths.data);
  });
  const manifest = join(copy.folder, MEDIA_LINKS);
  assert.deepEqual(json(manifest), entries);
  assert.equal(existsSync(join(copy.folder, name)), false);
  assert.deepEqual(json(join(copy.paths.home, 'links.json')).places, entries.map(e => e.to).sort());
  assert.ok(!projectCopyInfo(id).files.some(file => file.rel.startsWith('assets/')));
  const nativeFiles = await import(pathToFileURL(join(OPENFILM_DIR, 'studio/server/files.mjs')).href);
  const listing = await nativeFiles.listFiles(copy.folder);
  assert.equal(listing.links[name].to, video);
  assert.equal(listing.files.find(f => f.path === name).size, statSync(video).size);
  runLauncher(['start', '--no-open'], { data: copy.paths.data });
  started = true;
  const findDesktop = async () => null;
  const { fixture, readProject } = await prepareAutoApplyProject(id, { findDesktop });
  applier = createAutoApplier({ fixture, readProject, findDesktop });
  const gate = createCreativeCheck(applier.submit);
  const mcp = await startLocalMcp(readProject, { submitPlan: gate.submit, onValidated: gate.onValidated, autoApply: true });
  server = mcp.server;
  const call = async (name, args = {}) => {
    const response = await fetch(mcp.url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const text = await response.text();
    assert.doesNotMatch(text, /private-originals|linked-media-|[a-z]:[\\/]|\/Users\//i);
    const reply = JSON.parse(text);
    assert.ok(reply.result?.structuredContent, text.slice(0, 200));
    return reply.result.structuredContent;
  };
  const summary = await call('get_project_summary');
  const clip = summary.assets.find(a => a.path === name);
  assert.deepEqual([clip.w, clip.h, clip.dur], [640, 360, 5]);
  assert.ok(clip.audioSeconds > 4 && summary.assets.some(a => a.kind === 'audio' && a.dur > 19));
  assert.equal((await call('get_timeline')).tracks[0].clips[0].id, 'shot');
  assert.equal((await sampleVideos(fixture, (await readProject()).input, AbortSignal.timeout(20000))).length, 1);
  const plan = end => JSON.stringify({ openfilm_plan: 1, project: summary.project, rev: summary.rev, summary: '补一个镜头',
    ops: [{ op: 'insert', at: 2, track: 0, clip: { id: 'second', src: clip.id, time: [0, end] } }] });
  assert.equal((await call('validate_plan', { plan: plan(50) })).ok, false);
  assert.equal((await call('validate_plan', { plan: plan(1) })).ok, true);
  assert.equal((await call('submit_plan', { plan: plan(1) })).status, 'applied_to_copy');
  await applier.flush();
  assert.equal((await call('get_timeline')).tracks[0].clips.length, 2);
  const sheets = await generateProjectKeyframes(fixture, summary.assets, { minFrames: 2, maxFrames: 2, audioMode: 'waveform_all' });
  assert.ok(sheets.imageCount > 0 && sheets.audioCount > 0 && !sheets.skippedCount);
  assert.doesNotMatch(sheets.note, /private-originals/);
  const preview = await generatePreviewSheet(copy.folder, { data: copy.paths.data, count: 2 });
  assert.ok(statSync(preview.file).size > 0);
  const updated = [...entries, ref('assets/new.mp4', other)];
  put(manifest, JSON.stringify(updated));
  assert.throws(() => fixture.verifyInputs(), /变化/);
  assert.equal(fixture.acceptDesktopChanges().changed, true);
  fixture.verifyInputs();
  const desktop = await bindDesktopProject(copy.folder, { paths: copy.paths, projectId: fixture.projectId });
  const after = await callProjectTool(desktop, 'get_project_summary');
  assert.ok(after.assets.some(a => a.path === 'assets/new.mp4' && a.dur === 6));
  assert.doesNotMatch(JSON.stringify(after), /private-originals/);
  const saved = await saveCopyAsProject({ copyId: id, library: join(root, 'library') });
  assert.deepEqual(json(join(saved.folder, MEDIA_LINKS)), updated);
  assert.equal(existsSync(join(saved.folder, name)), false);
  assert.match(readFileSync(join(saved.folder, 'film.html'), 'utf8'), /second/);
  assert.equal((await applier.undoLast()).ok, true);
  assert.equal((await call('get_timeline')).tracks[0].clips.length, 1);
  await applier.close();
  runLauncher(['stop'], { data: copy.paths.data });
  started = false;
  const cleanup = await cleanupProjectCopies({ onlyIds: [id], minAgeMs: 0, rememberedId: null });
  assert.deepEqual(cleanup.deletedIds, [id]);
  assert.deepEqual(fingerprint(), before);
});

test('empty and shadowed aliases are harmless, unused dead links are pruned, missing clips name only the alias', async t => {
  const { source, external } = setup(t);
  const manifest = join(source, MEDIA_LINKS);
  const alias = 'assets/live.mp4';
  put(join(source, 'film.html'), film(alias));
  put(join(source, alias), 'local');
  for (const text of ['', '[]', JSON.stringify([ref(alias, join(external, 'missing.mp4')), ref('assets/old.mp4', join(external, 'old.mp4'))])]) {
    put(manifest, text);
    const copy = prepareProjectCopy(source);
    t.after(() => remove(sessionRoot, copy.paths.data));
    assert.deepEqual(json(join(copy.folder, MEDIA_LINKS)), []);
    assert.equal(readFileSync(projectMedia(copy.folder).resolve(alias), 'utf8'), 'local');
  }
  put(join(source, 'film.html'), film('assets/old.mp4'));
  const missing = e => e.message.includes('assets/old.mp4') && !e.message.includes(external);
  assert.throws(() => prepareProjectCopy(source), missing);
  await assert.rejects(prepareProjectCopyAsync(source), missing);
});

test('media-only project expands native folder aliases without delegating symlinks, device paths or non-media', async t => {
  const { source, external, root } = setup(t);
  const original = join(external, 'media', 'camera', 'take.mp4');
  put(original, 'example');
  put(join(external, 'media', 'ignore.exe'), 'not media');
  put(join(external, '.env'), 'not media');
  put(join(root, 'unapproved.mp4'), 'outside the list');
  symlinkSync(dirname(original), join(external, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  const entries = [ref('assets/reel', join(external, 'media'), true),
    ref('assets/link.mp4', join(external, 'alias', 'take.mp4')), ref('assets/fake.mp4', join(external, '.env')),
    ref('assets/fake2.mp4', join(external, 'media', 'ignore.exe')), ref('assets/unsafe.mp4', join(root, 'unapproved.mp4')),
    ref('assets/network.mp4', '\\\\server\\share\\video.mp4'), ref('assets/device.mp4', '\\\\?\\C:\\video.mp4')];
  put(join(source, MEDIA_LINKS), JSON.stringify(entries));
  assert.equal(resolveProjectFolder(source), source);
  assert.equal(resolveProjectFolder(join(source, MEDIA_LINKS)), source);
  const copy = await prepareProjectCopyAsync(source);
  t.after(() => remove(sessionRoot, copy.paths.data));
  assert.ok(existsSync(join(copy.folder, 'film.html')));
  assert.deepEqual(json(join(copy.folder, MEDIA_LINKS)), [ref('assets/reel/camera/take.mp4', original)]);
  assert.deepEqual(json(join(copy.paths.home, 'links.json')), { places: [original] });
  assert.equal(existsSync(join(copy.folder, 'assets/reel/camera/take.mp4')), false);
  put(join(source, 'film.html'), film('assets/link.mp4'));
  assert.throws(() => prepareProjectCopy(source), /assets\/link\.mp4/);
});

function hardlink(original, path) {
  mkdirSync(dirname(path), { recursive: true });
  linkSync(original, path);
  assert.ok(lstatSync(path).nlink > 1);
}

const directoryLink = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');

// Windows without Developer Mode only permits directory junctions. In that
// case reference the same file through a real junction to its parent.
function linkedAsset(source, name, target) {
  const path = join(source, name);
  try {
    symlinkSync(target, path, 'file');
    return name;
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    const dir = name.split('.')[0];
    directoryLink(dirname(target), join(source, dir));
    return dir + '/' + basename(target);
  }
}

function independent(source, folder, rel) {
  const path = join(folder, rel);
  const stat = lstatSync(path, { bigint: true });
  assert.ok(stat.isFile());
  assert.equal(stat.nlink, 1n);
  assert.notEqual(stat.ino, statSync(join(source, rel), { bigint: true }).ino);
  assert.equal(digest(path), digest(join(source, rel)));
}

test('both copy paths isolate hardlinked code, metadata and unapproved assets, and merge approved aliases', async t => {
  const { root, source, external, home } = setup(t);
  const inputs = {
    'captions.vtt': 'WEBVTT\n', 'scenes/a.html': 'scene', 'shared/a.js': 'shared', 'mg/a.js': 'mg',
    'titles/a.html': 'title', 'transitions/a.html': 'transition', '.openfilm/settings.json': '{}',
    'assets/local.mp4': 'local', 'assets/候选.mp4': 'candidate',
  };
  const virtual = ref('assets/native.mp4', join(external, 'native.mp4'));
  for (const [rel, data] of Object.entries({ ...inputs, [MEDIA_LINKS]: JSON.stringify([virtual]), 'assets/empty/.gitkeep': '' })) {
    const original = join(root, 'originals', rel);
    put(original, data);
    hardlink(original, join(source, rel));
  }
  put(virtual.to, 'native');
  put(join(external, 'take.mp4'), 'take');
  put(join(external, 'sub.vtt'), 'WEBVTT\n');
  const sub = linkedAsset(source, 'assets/sub.vtt', join(external, 'sub.vtt'));
  inputs['film.html'] = film('assets/camera/take.mp4').replace('</body>', '<section><track kind="captions" src="' + sub + '"></section></body>');
  put(join(root, 'originals/film.html'), inputs['film.html']);
  hardlink(join(root, 'originals/film.html'), join(source, 'film.html'));
  const approved = join(source, 'assets/approved.mp4');
  hardlink(virtual.to, approved);
  put(join(home, 'links.json'), JSON.stringify({ places: [external, approved] }));
  symlinkSync(external, join(source, 'assets/camera'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const prepare of [prepareProjectCopy, prepareProjectCopyAsync]) {
    const copy = await prepare(source);
    t.after(() => remove(sessionRoot, copy.paths.data));
    for (const rel of Object.keys(inputs)) independent(source, copy.folder, rel);
    assert.ok(!existsSync(join(copy.folder, 'assets/empty/.gitkeep')));
    const manifest = join(copy.folder, MEDIA_LINKS);
    assert.equal(lstatSync(manifest).nlink, 1);
    const expected = { 'assets/approved.mp4': approved, 'assets/camera/take.mp4': join(external, 'take.mp4'),
      [sub]: join(external, 'sub.vtt'), [virtual.name]: virtual.to };
    assert.deepEqual(Object.fromEntries(json(manifest).map(e => [e.name, e.to])), expected);
    assert.deepEqual(json(join(copy.paths.home, 'links.json')).places, Object.values(expected).sort());
    for (const rel of Object.keys(expected)) assert.ok(!existsSync(join(copy.folder, rel)));
    assert.deepEqual(json(join(source, MEDIA_LINKS)), [virtual]);
  }
});

test('invalid links and unsupported entries report only the relative path, reason and remedy', async t => {
  const { root, source, external } = setup(t);
  const rel = 'assets/camera';
  mkdirSync(join(source, 'assets'), { recursive: true });
  put(join(external, 'real.mp4'), 'media');
  directoryLink(external, join(external, 'nested'));
  const cases = [
    [rel, join(external, 'missing'), /符号链接.*失效/],
    [rel, join(external, 'nested'), /符号链接.*嵌套/],
    [rel, root, /符号链接.*授权/],
    [rel, sessionRoot, /符号链接.*副本/],
    ['.openfilm/settings.json', root, /符号链接/],
    ['scenes', external, /符号链接/],
    ['.openfilm/id', external, /符号链接/],
    ['assets/.gitkeep', null, /点号.*隐藏文件/],
    ['assets/movie.xyz', null, /不支持/],
  ];
  for (const [name, to, reason] of cases) {
    const alias = name === rel ? rel + '/real.mp4' : name;
    put(join(source, 'film.html'), film(alias));
    const file = join(source, name);
    mkdirSync(dirname(file), { recursive: true });
    if (to) directoryLink(to, file);
    else put(file, 'nonempty');
    const matches = e => e.message.includes('「' + alias + '」') && reason.test(e.message)
      && /请.*重试/.test(e.message) && !e.message.includes(root) && !/[a-z]:[\\/]/i.test(e.message);
    assert.throws(() => prepareProjectCopy(source), matches);
    await assert.rejects(prepareProjectCopyAsync(source), matches);
    unlinkSync(file);
  }
});

for (const card of [true, false]) {
  test('picker ' + (card ? 'card with mixed links' : 'manual path with hardlinks') + ' retains all video candidates in Gemini', { timeout: 60000 }, async t => {
    const { root, source, external, home } = setup(t);
    const originals = makeMedia(external);
    const first = join(originals, 'clip-a.mp4'), second = join(originals, 'clip-b.mp4');
    const candidate = 'assets/镜头/初剪.mp4', extra = 'assets/候选.mp4';
    const approved = join(source, candidate);
    hardlink(second, approved);
    hardlink(first, join(source, extra));
    put(join(home, 'links.json'), JSON.stringify({ places: [external, approved] }));
    const used = card ? linkedAsset(source, 'assets/上轨.mp4', first) : 'assets/上轨.mp4';
    put(join(source, 'film.html'), film(used));
    if (card) {
      directoryLink(join(root, 'absent'), join(source, 'assets/未引用'));
    } else hardlink(first, join(source, used));
    const fingerprint = () => [first, second, approved, join(source, extra), join(source, used),
      join(source, 'film.html'), join(home, 'links.json')].map(path => {
      const st = lstatSync(path, { bigint: true });
      return [digest(path), st.ino, st.mtimeNs, st.nlink];
    });
    const before = fingerprint();
    const picker = await startCityCut(0, { projectsRoot: root, autoApply: false });
    let context, copyRoot;
    try {
      ({ context } = await launchBrowser(join(root, 'browser')));
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.goto(picker.url);
      const key = await page.locator('meta[name="local-key"]').getAttribute('content');
      const submit = async () => {
        if (card) await page.getByRole('button', { name: /外链剪辑/ }).click();
        else {
          await page.locator('#folderInput').fill('"' + join(source, 'film.html') + '"');
          await page.locator('#toggle').click();
        }
      };
      const bad = join(source, card ? 'assets/错误' : 'assets/.hidden');
      if (card) {
        directoryLink(root, bad);
        put(join(source, 'film.html'), film('assets/错误/denied.mp4'));
      } else put(bad, 'hidden');
      await submit();
      const alert = page.locator('#error');
      await alert.waitFor();
      const message = await alert.innerText();
      assert.match(message, card ? /assets\/错误\/denied\.mp4.*符号链接.*授权.*请.*重试/ : /assets\/\.hidden.*点号.*请.*重试/);
      assert.ok(!message.includes(root));
      unlinkSync(bad);
      if (card) put(join(source, 'film.html'), film(used));
      const ready = fingerprint();
      await submit();
      await page.locator('#title').filter({ hasText: '外链剪辑' }).waitFor();
      const { folder } = await (await fetch(picker.url + '/status', {
        headers: { 'x-local-key': key, origin: picker.url }, signal: AbortSignal.timeout(5000),
      })).json();
      copyRoot = dirname(dirname(folder));
      const { paths } = projectCopyInfo(basename(copyRoot));
      const reader = await bindDesktopProject(folder, { paths });
      const summary = await callProjectTool(reader, 'get_project_summary');
      assert.deepEqual(summary.assets.map(a => a.path).sort(), [used, candidate, extra].sort());
      assert.equal(summary.assets.find(a => a.path === candidate).dur, 6);
      assert.doesNotMatch(JSON.stringify(summary), /private-originals|linked-media-|[a-z]:[\\/]/i);
      assert.ok(!existsSync(join(folder, candidate)));
      independent(source, folder, extra);
      if (card) assert.equal(projectMedia(folder).resolve(used), first);
      else independent(source, folder, used);
      assert.deepEqual(fingerprint(), ready);
      assert.deepEqual(ready.slice(0, 5), before.slice(0, 5));
      assert.ok(!existsSync(join(source, MEDIA_LINKS)));
    } finally {
      try { await context?.close(); } finally { await picker.close(); }
      if (copyRoot) remove(sessionRoot, copyRoot);
    }
  });
}
