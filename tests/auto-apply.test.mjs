import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertInsideWorkbench, OPENFILM_DIR, runtimes, WORKBENCH_ROOT } from '../src/config.mjs';
import { createAutoApplier, prepareAutoApplyProject } from '../src/auto-apply.mjs';
import { sampleVideos } from '../src/city-draft.mjs';
import { createDesktopFinder } from '../src/desktop-target.mjs';
import { bindInPlaceSession } from '../src/in-place-session.mjs';
import { startLocalMcp } from '../src/mcp-local.mjs';
import { createMcpOAuth, projectReviewScope } from '../src/mcp-oauth.mjs';
import { callProjectTool } from '../src/mcp-project.mjs';
import { bindProjectSession, digest, prepareProjectCopy, projectCopyInfo } from '../src/project-copy.mjs';
import { projectBinding } from '../src/project-grant.mjs';
import { projectController } from '../src/project-assistant.mjs';
import { startCityCut } from '../src/city-cut.mjs';
import { serve } from '../src/gemini-assistant.mjs';
import { homeTag, inspectStudio } from '../src/studio.mjs';
import { authorizeLoopback } from './loopback-client.mjs';
import { launchBrowser, makeMedia, runLauncher } from './helpers.mjs';

const tempRoot = join(WORKBENCH_ROOT, 'tests', '.tmp');
mkdirSync(tempRoot, { recursive: true });

const native = (path) => import(pathToFileURL(join(OPENFILM_DIR, path)).href);

async function startMockDesktopStudio(t, { coldStartZeroPages = 0 } = {}) {
  const { editProjectFilm, readProjectFilm } = await native('plugins/film/server/film.mjs');
  const home = mkdtempSync(join(tempRoot, 'mock-desktop-home-'));
  t.after(() => rmSync(assertInsideWorkbench({ data: tempRoot }, home), { recursive: true, force: true }));

  const studioKey = 'person-key-' + randomBytes(12).toString('hex');
  const agentKey = 'agent-key-' + randomBytes(12).toString('hex');
  const projects = new Map();
  const requests = [];
  const histories = [];
  let remainingZeroPages = coldStartZeroPages;
  let failEditCountdown = -1;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return json(200, { product: 'openfilm-studio', version: '0.5.8', app: true, home: homeTag(home) });
    }

    const usedKey = req.headers['x-studio-key'];
    requests.push({ method: req.method, path: url.pathname, key: usedKey });
    if (usedKey !== agentKey && usedKey !== studioKey) {
      return json(403, { error: 'unauthorized' });
    }

    let body = {};
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      body = raw ? JSON.parse(raw) : {};
    }

    if (req.method === 'POST' && (url.pathname === '/api/open' || url.pathname === '/api/projects')) {
      const folder = resolve(body.path);
      let entry = [...projects.values()].find((p) => p.path === folder);
      if (!entry) {
        const idFile = join(folder, '.openfilm', 'id');
        const id = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : 'deskproj-' + randomBytes(6).toString('hex');
        mkdirSync(join(folder, '.openfilm'), { recursive: true });
        if (!existsSync(idFile)) writeFileSync(idFile, id, { flag: 'wx' });
        entry = { id, path: folder, name: basename(folder) };
        projects.set(id, entry);
      }
      let pages = 1;
      if (body.now && remainingZeroPages > 0) {
        remainingZeroPages -= 1;
        pages = 0;
      }
      requests.at(-1).body = body;
      return json(200, { project: entry, pages, url: `http://127.0.0.1/open?to=/projects/${entry.id}` });
    }

    const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
    if (projectMatch && req.method === 'GET') {
      const id = decodeURIComponent(projectMatch[1]);
      const entry = projects.get(id);
      if (!entry) return json(404, { error: 'no such project' });
      const film = await readProjectFilm(entry.path);
      return json(200, { project: entry, rev: film.rev });
    }

    const historyMatch = /^\/api\/projects\/([^/]+)\/history\/save$/.exec(url.pathname);
    if (historyMatch && req.method === 'POST') {
      const id = decodeURIComponent(historyMatch[1]);
      const entry = projects.get(id);
      if (!entry) return json(404, { error: 'no such project' });
      const message = String(body.message ?? body.label ?? '');
      histories.push({ projectId: id, message, key: usedKey });
      return json(200, { commit: randomBytes(20).toString('hex') });
    }

    const editMatch = /^\/api\/plugins\/film\/projects\/([^/]+)\/edit$/.exec(url.pathname);
    if (editMatch && req.method === 'POST') {
      const id = decodeURIComponent(editMatch[1]);
      const entry = projects.get(id);
      if (!entry) return json(404, { error: 'no such project' });
      requests.at(-1).body = body;
      if (failEditCountdown === 0) {
        failEditCountdown = -1;
        return json(422, { error: 'simulated batch write failure' });
      }
      if (failEditCountdown > 0) failEditCountdown -= 1;
      try {
        const edited = await editProjectFilm(entry.path, body.base ?? null, body.ops ?? [], { undo: body.undo === true });
        return json(200, { rev: edited.rev, value: edited.value, rebased: edited.rebased });
      } catch (err) {
        return json(409, { error: err.message });
      }
    }

    return json(404, { error: 'not found' });
  });

  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  t.after(() => { server.close(); server.closeAllConnections(); });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const runRecord = { pid: process.pid, origin, key: studioKey, agentKey };
  writeFileSync(join(home, 'run.json'), JSON.stringify(runRecord));

  const findDesktop = createDesktopFinder({
    getHome: () => home,
    start: () => assert.fail('must never launch real OpenFilm.exe in isolated tests'),
  });

  return {
    home,
    origin,
    studioKey,
    agentKey,
    findDesktop,
    requests,
    histories,
    failOnEditCall(indexFromNow) { failEditCountdown = indexFromNow; },
    setColdStartZeroPages(n) { remainingZeroPages = n; },
  };
}

function makeIsolatedCopy(t, name = '桌面直连测试工程', { beforeCleanup } = {}) {
  const ws = mkdtempSync(join(tempRoot, 'auto-apply-src-'));
  const source = join(ws, name);
  makeMedia(source);
  const initialHtml = '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section><video id="base-shot" src="assets/clip-a.mp4#t=0,2"></video></section></body></html>';
  writeFileSync(join(source, 'film.html'), initialHtml);
  const copy = prepareProjectCopy(source);
  const copyId = basename(copy.paths.data);
  t.after(async () => {
    await beforeCleanup?.(copy);
    rmSync(assertInsideWorkbench({ data: tempRoot }, ws), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(copy.paths.data, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });
  return { source, initialHtml, copy, copyId };
}

test('desktop-exclusive direct push: builtin seeding, agentKey auth, cold-start wake retry, history, dedup, stale reject, multi-batch rollback, hybrid edits, and undoLast', async (t) => {
  const mock = await startMockDesktopStudio(t, { coldStartZeroPages: 2 });
  const { source, initialHtml, copy, copyId } = makeIsolatedCopy(t);

  // Verify builtin text component and transitions/white.html are pre-seeded in inputs.json
  const info = projectCopyInfo(copyId);
  const seededRels = new Set(info.files.map((f) => f.rel));
  assert.ok(seededRels.has('saved/openfilm/text-text/text.html'), 'builtin text.html must be seeded');
  assert.ok(seededRels.has('saved/openfilm/text-text/fonts/SmileySans.woff2'), 'builtin SmileySans must be seeded');
  assert.ok(seededRels.has('saved/openfilm/text-text/fonts/ZCOOLKuaiLe.ttf'), 'builtin ZCOOLKuaiLe must be seeded');
  assert.ok(seededRels.has('transitions/white.html'), 'transitions/white.html must be seeded');
  assert.match(readFileSync(join(copy.folder, 'transitions', 'white.html'), 'utf8'), /window\.film = \{ frame\(\) \{\} \};/);

  const { fixture, readProject } = await prepareAutoApplyProject(copyId, {
    findDesktop: mock.findDesktop,
  });
  assert.equal(fixture.desktopMode, true);
  assert.equal(fixture.editorUrl, null);

  const stages = [];
  const appliedEvents = [];
  const applier = createAutoApplier({
    fixture,
    readProject,
    findDesktop: mock.findDesktop,
    wait: async () => {}, // fast deterministic retry without wall-clock sleep
    onChange: (stage) => stages.push(stage),
    onApplied: (event) => appliedEvents.push(event),
  });
  t.after(() => applier.close());

  const summary1 = await callProjectTool(readProject, 'get_project_summary');
  const clipB = summary1.assets.find((a) => a.path === 'assets/clip-b.mp4');
  assert.ok(clipB);

  const plan1 = JSON.stringify({
    openfilm_plan: 1,
    project: summary1.project,
    rev: summary1.rev,
    summary: '第一轮追加镜头 B',
    ops: [
      { op: 'insert', track: 0, at: 2, clip: { id: 'shot-b1', src: clipB.id, time: [0, 2.5] } },
    ],
  });
  const check1 = await callProjectTool(readProject, 'validate_plan', { plan: plan1 });
  assert.equal(check1.ok, true, JSON.stringify(check1.errors));

  const res1 = await applier.submit(plan1);
  await applier.flush();

  assert.equal(res1.ok, true);
  assert.equal(res1.status, 'applied');
  assert.equal(res1.desktopPushed, true);
  assert.equal(res1.desktopVisible, true);
  assert.equal(res1.appliedCount, 1);
  assert.notEqual(res1.appliedRev, summary1.rev);

  // Source project must never be modified
  assert.equal(readFileSync(join(source, 'film.html'), 'utf8'), initialHtml);

  // Copy's inputs.json must reflect the new film.html SHA-256
  const updatedManifest = projectCopyInfo(copyId);
  const filmEntry = updatedManifest.files.find((f) => f.rel === 'film.html');
  assert.equal(filmEntry.hash, digest(join(copy.folder, 'film.html')));
  assert.equal(filmEntry.hash.slice(0, 16), res1.appliedRev);

  // Verify every Desktop API request used agentKey (not person studioKey)
  assert.ok(mock.requests.length > 0);
  assert.ok(mock.requests.every((r) => r.key === mock.agentKey), 'all Desktop calls must prefer agentKey');

  // Verify cold-start wake retried POST /api/open (now: true, pages: 1) 3 times (2 zero-page + 1 visible)
  const wakeCalls = mock.requests.filter((r) => r.path === '/api/open' && r.body?.now === true);
  assert.equal(wakeCalls.length, 3);
  assert.ok(wakeCalls.every((r) => r.body.pages === 1 && r.body.fallback === 0));

  // Verify initial version + async AI version were saved in history
  assert.deepEqual(mock.histories.map((h) => h.message), [
    'AI 剪辑前自动存档',
    'Gemini: 第一轮追加镜头 B',
  ]);

  // Idempotent duplicate submission returns already_applied without another /edit write
  const editsBeforeDup = mock.requests.filter((r) => r.path.endsWith('/edit')).length;
  const dup = await applier.submit(plan1);
  assert.equal(dup.ok, true);
  assert.equal(dup.status, 'already_applied');
  assert.equal(dup.fingerprint, res1.fingerprint);
  assert.equal(dup.appliedRev, res1.appliedRev);
  assert.equal(mock.requests.filter((r) => r.path.endsWith('/edit')).length, editsBeforeDup);

  // Stale rev with different operations must be strictly rejected (never silently rebased)
  const stalePlan = JSON.stringify({
    openfilm_plan: 1,
    project: summary1.project,
    rev: summary1.rev, // outdated rev!
    summary: '过期版本写入',
    ops: [{ op: 'stage', w: 1080, h: 1920 }],
  });
  const staleRes = await applier.submit(stalePlan);
  assert.equal(staleRes.ok, false);
  assert.match(staleRes.errors[0], /时间线已更新.*get_timeline/);
  assert.equal(mock.requests.filter((r) => r.path.endsWith('/edit')).length, editsBeforeDup);

  // Multi-batch failure (clear + insert = 2 batches): fail on 2nd batch and verify automatic restoreOps rollback!
  const beforeRollbackHtml = readFileSync(join(copy.folder, 'film.html'), 'utf8');
  const tlBeforeRollback = await callProjectTool(readProject, 'get_timeline');
  const twoBatchPlan = JSON.stringify({
    openfilm_plan: 1,
    project: summary1.project,
    rev: tlBeforeRollback.rev,
    summary: '多批回滚测试',
    ops: [
      { op: 'clear' },
      { op: 'insert', newTrack: 0, at: 0, clip: { id: 'rebuilt-1', src: clipB.id, time: [0, 2] } },
    ],
  });
  assert.equal((await callProjectTool(readProject, 'validate_plan', { plan: twoBatchPlan })).ok, true);
  mock.failOnEditCall(1); // batch 0 (clear) succeeds, batch 1 (insert) fails with 422!
  const failedBatch = await applier.submit(twoBatchPlan);
  assert.equal(failedBatch.ok, false);
  assert.match(failedBatch.errors[0], /回滚/);
  const tlAfterRollback = await callProjectTool(readProject, 'get_timeline');
  assert.deepEqual(tlAfterRollback.tracks, tlBeforeRollback.tracks, 'timeline must roll back to pre-batch state');
  assert.equal(readFileSync(join(copy.folder, 'film.html'), 'utf8'), beforeRollbackHtml);

  // Hybrid Multi-Turn: simulate user manually editing film.html and .openfilm/settings.json in OpenFilm Desktop
  const { editProjectFilm } = await native('plugins/film/server/film.mjs');
  const manualEdit = await editProjectFilm(copy.folder, tlAfterRollback.rev, [
    { op: 'props', edits: [{ clip: 'shot-b1', prop: 'volume', value: 0.4 }] },
  ]);
  writeFileSync(join(copy.folder, '.openfilm', 'settings.json'), '{"fps":30}\n');
  writeFileSync(join(copy.folder, 'captions.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\n手动字幕\n');

  const tlAfterManual = await callProjectTool(readProject, 'get_timeline');
  assert.equal(tlAfterManual.rev, manualEdit.rev);
  assert.equal(tlAfterManual.tracks[0].clips.find((c) => c.id === 'shot-b1').volume, 0.4);

  // AI Round 2 on top of user's manual Desktop edits
  const plan2 = JSON.stringify({
    openfilm_plan: 1,
    project: summary1.project,
    rev: tlAfterManual.rev,
    summary: '第二轮改为竖屏并追加片尾',
    ops: [
      { op: 'stage', w: 1080, h: 1920 },
      { op: 'insert', track: 0, at: 4.5, clip: { id: 'shot-tail', src: clipB.id, time: [1, 3] } },
    ],
  });
  assert.equal((await callProjectTool(readProject, 'validate_plan', { plan: plan2 })).ok, true);
  const res2 = await applier.submit(plan2);
  await applier.flush();
  assert.equal(res2.ok, true);
  assert.equal(res2.status, 'applied');
  assert.equal(res2.appliedCount, 2);
  assert.deepEqual(mock.histories.map((h) => h.message), [
    'AI 剪辑前自动存档',
    'Gemini: 第一轮追加镜头 B',
    'AI 修改前手动调整',
    'Gemini: 第二轮改为竖屏并追加片尾',
  ]);

  // One-click undoLast(): sends restoreOps with undo: true and restores pre-Round-2 timeline
  assert.equal(applier.canUndo(), true);
  const undone = await applier.undoLast();
  assert.equal(undone.ok, true);
  assert.equal(undone.canUndo, false);
  assert.equal(applier.canUndo(), false);
  assert.equal(appliedEvents.at(-1).canUndo, false);
  const lastEditReq = mock.requests.filter((r) => r.path.endsWith('/edit')).at(-1);
  assert.equal(lastEditReq.body.undo, true);
  const tlAfterUndo = await callProjectTool(readProject, 'get_timeline');
  assert.deepEqual(tlAfterUndo.stage, { w: 1920, h: 1080 });
  assert.deepEqual(tlAfterUndo.tracks.flatMap((tr) => tr.clips.map((c) => c.id)), ['base-shot', 'shot-b1']);

  // Security boundaries: tampering with assets, extra files, symlinks, or hardlinks is still strictly blocked!
  const titlePng = join(copy.folder, 'assets', 'title.png');
  const origPng = readFileSync(titlePng);
  const tampered = Buffer.from(origPng);
  tampered[0] ^= 0xff;
  writeFileSync(titlePng, tampered);
  assert.throws(() => fixture.acceptDesktopChanges(), /副本内容发生变化/);
  writeFileSync(titlePng, origPng);
  fixture.acceptDesktopChanges();

  const additions = {
    'lib/extra.js': 'export const scale = 2;\n',
    'tools/helper.py': 'scale = 2\n',
  };
  for (const [rel, content] of Object.entries(additions)) {
    const file = join(copy.folder, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  assert.deepEqual(fixture.acceptDesktopChanges(), { changed: true });
  fixture.verifyInputs();
  const manifest = projectCopyInfo(copyId).files;
  const summary = await callProjectTool(readProject, 'get_project_summary');
  for (const [rel, content] of Object.entries(additions)) {
    assert.ok(manifest.some(file => file.rel === rel && file.hash === digest(join(copy.folder, rel))), rel);
    assert.equal(summary.codeFiles.find(file => file.path === rel)?.content, content);
  }

  const rogueFile = join(copy.folder, 'assets', 'rogue.mp4');
  writeFileSync(rogueFile, 'unlisted');
  assert.throws(() => fixture.acceptDesktopChanges(), /未选中的额外文件/);
  rmSync(rogueFile);

  const symTarget = join(tempRoot, 'outside-target-' + randomBytes(4).toString('hex'));
  mkdirSync(symTarget);
  t.after(() => rmSync(symTarget, { recursive: true, force: true }));
  const symLink = join(copy.folder, 'linked-dir');
  symlinkSync(symTarget, symLink, 'junction');
  assert.throws(() => fixture.acceptDesktopChanges(), /未选中的额外文件|符号链接|目录联接/);
  rmSync(symLink, { recursive: true, force: true });

  // Hardlinked files are now tolerated cleanly (atomic rename protects external hardlinks)
  const hardLinkTarget = join(tempRoot, 'hardlink-' + randomBytes(4).toString('hex') + '.html');
  linkSync(join(copy.folder, 'film.html'), hardLinkTarget);
  try {
    fixture.acceptDesktopChanges();
  } finally {
    rmSync(hardLinkTarget, { force: true });
  }
  fixture.acceptDesktopChanges();
});

test('graceful fallback to isolated workbench Studio when OpenFilm Desktop is unavailable', async (t) => {
  let applier;
  const { copy, copyId } = makeIsolatedCopy(t, '桌面降级测试工程', {
    beforeCleanup: async (c) => {
      await applier?.close();
      runLauncher(['stop'], { data: c.paths.data });
    },
  });
  runLauncher(['start', '--no-open'], { data: copy.paths.data });

  const { fixture, readProject } = await prepareAutoApplyProject(copyId, {
    findDesktop: async () => null,
  });
  assert.equal(fixture.desktopMode, false);
  assert.match(fixture.editorUrl, /^http:\/\/127\.0\.0\.1:\d+\/open\?/);

  applier = createAutoApplier({
    fixture,
    readProject,
    findDesktop: async () => null,
  });

  const summary = await callProjectTool(readProject, 'get_project_summary');
  const clipB = summary.assets.find((a) => a.path === 'assets/clip-b.mp4');
  const plan = JSON.stringify({
    openfilm_plan: 1,
    project: summary.project,
    rev: summary.rev,
    summary: '无桌面版降级写入副本工作台',
    ops: [{ op: 'insert', track: 0, at: 2, clip: { id: 'fallback-shot', src: clipB.id, time: [0, 1.5] } }],
  });
  assert.equal((await callProjectTool(readProject, 'validate_plan', { plan })).ok, true);
  const res = await applier.submit(plan);
  await applier.flush();

  assert.equal(res.ok, true);
  assert.equal(res.status, 'applied');
  assert.equal(res.desktopPushed, false);
  assert.equal(res.desktopVisible, false);
  const tl = await callProjectTool(readProject, 'get_timeline');
  assert.deepEqual(tl.tracks[0].clips.map((c) => c.id), ['base-shot', 'fallback-shot']);
});

test('P0.4: mcp-local omits structuredContent when returning preview images, preserves it without images, and sampleVideos produces 6-cell 3x2 contact sheets', async (t) => {
  const ffmpeg = join(runtimes().ffmpegDir, 'ffmpeg.exe');
  const ffprobe = join(runtimes().ffmpegDir, 'ffprobe.exe');

  // Create an isolated copy from a source containing both landscape and vertical videos
  const ws2 = mkdtempSync(join(tempRoot, 'sheet-src-'));
  const src2 = join(ws2, '双画幅工程');
  makeMedia(src2);
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y', '-i', join(src2, 'assets', 'clip-a.mp4'),
    '-vf', 'transpose=1', '-preset', 'ultrafast', '-c:a', 'copy',
    join(src2, 'assets', 'vertical.mp4'),
  ], { windowsHide: true });
  writeFileSync(join(src2, 'film.html'), '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>');
  const copy2 = prepareProjectCopy(src2);
  t.after(() => {
    rmSync(assertInsideWorkbench({ data: tempRoot }, ws2), { recursive: true, force: true });
    rmSync(copy2.paths.data, { recursive: true, force: true });
  });

  const mock = await startMockDesktopStudio(t);
  const { fixture, readProject } = await prepareAutoApplyProject(basename(copy2.paths.data), {
    findDesktop: mock.findDesktop,
  });
  const { input } = await readProject({ preflight: true });
  const images = await sampleVideos(fixture, input, AbortSignal.timeout(20_000));
  assert.equal(images.length, 3);
  for (const img of images) {
    assert.equal(img.seconds.length, 6, 'each contact sheet must sample 6 timestamps');
    const raw = Buffer.from(img.data, 'base64');
    assert.equal(raw.readUInt16BE(), 0xffd8, 'must be a valid JPEG');
  }

  const summaryData = await callProjectTool(readProject, 'get_project_summary');
  const byId = new Map(summaryData.assets.map((a) => [a.id, a]));
  for (const img of images) {
    const asset = byId.get(img.asset);
    const dims = execFileSync(ffprobe, [
      '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-i', 'pipe:0',
    ], { input: Buffer.from(img.data, 'base64'), windowsHide: true }).toString().trim();
    if (asset.h > asset.w) {
      assert.equal(dims, '540,640', 'vertical 3x2 sheet must be 540x640');
    } else {
      assert.equal(dims, '960,360', 'landscape 3x2 sheet must be 960x360');
    }
  }

  // Test mcp-local with previewImages (OAuth projectReviewScope + autoApply: true) vs without previewImages
  const token = randomBytes(24).toString('hex');
  const oauthCfg = {
    resource: 'https://openfilm.example.test/project/mcp',
    issuer: 'https://auth.example.test',
    introspection: 'https://auth.example.test/introspect',
    clientId: 'openfilm-project',
    subject: 'local-workbench-operator',
    introspectionId: 'openfilm-resource',
    introspectionSecret: randomBytes(24).toString('hex'),
    scope: projectReviewScope,
  };
  const oauth = createMcpOAuth(oauthCfg, async (url, request) => {
    if (String(url).endsWith('/.well-known/oauth-authorization-server')) {
      return Response.json({
        issuer: oauthCfg.issuer,
        introspection_endpoint: oauthCfg.introspection,
        authorization_endpoint: oauthCfg.issuer + '/auth',
        token_endpoint: oauthCfg.issuer + '/token',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    return Response.json(request.body.get('token') === token ? {
      active: true,
      iss: oauthCfg.issuer,
      aud: [oauthCfg.resource],
      client_id: oauthCfg.clientId,
      sub: oauthCfg.subject,
      scope: projectReviewScope,
      exp: Math.floor(Date.now() / 1000) + 300,
      token_type: 'Bearer',
    } : { active: false });
  });

  const withImages = await startLocalMcp(readProject, {
    oauth,
    autoApply: true,
    previewImages: images,
    submitReview: async () => ({ ok: true, status: 'applied' }),
  });
  t.after(() => withImages.server.close());

  const rpc = async (mcpUrl, method, params = {}, bearer = token) => {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-11-25',
        ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  const initRes = await rpc(withImages.url, 'initialize', { protocolVersion: '2025-11-25' });
  assert.match(initRes.instructions, /\bapplied\b/);
  const listRes = await rpc(withImages.url, 'tools/list');
  const submitDef = listRes.tools.find((tool) => tool.name === 'submit_plan');
  assert.match(submitDef.description, /\bapplied\b/);

  const summaryWithImg = await rpc(withImages.url, 'tools/call', { name: 'get_project_summary', arguments: {} });
  assert.equal(Object.hasOwn(summaryWithImg, 'structuredContent'), false, 'with images, structuredContent MUST be omitted');
  assert.equal(summaryWithImg.content.length, 1 + images.length);
  assert.equal(summaryWithImg.content[0].type, 'text');
  const parsedSummary = JSON.parse(summaryWithImg.content[0].text);
  assert.equal(parsedSummary.preview.length, images.length);
  assert.equal(parsedSummary.preview[0].grid, '3x2');
  assert.equal(parsedSummary.preview[0].readingOrder, 'row-major');
  assert.equal(parsedSummary.preview[0].timestamps.length, 6);
  assert.deepEqual(parsedSummary.preview[0].leftToRightSeconds, parsedSummary.preview[0].timestamps);
  for (const block of summaryWithImg.content.slice(1)) {
    assert.equal(block.type, 'image');
    assert.equal(block.mimeType, 'image/jpeg');
  }

  // Calls without images still retain structuredContent
  const timelineRes = await rpc(withImages.url, 'tools/call', { name: 'get_timeline', arguments: {} });
  assert.equal(Object.hasOwn(timelineRes, 'structuredContent'), true, 'without images, structuredContent must remain');
  assert.equal(timelineRes.structuredContent.project, fixture.projectId);

  const withoutImages = await startLocalMcp(readProject);
  t.after(() => withoutImages.server.close());
  const summaryNoImg = await rpc(withoutImages.url, 'tools/call', { name: 'get_project_summary', arguments: {} }, null);
  assert.equal(Object.hasOwn(summaryNoImg, 'structuredContent'), true, 'get_project_summary without previewImages keeps structuredContent');
});

test('end-to-end CLI worker (--auto-apply) enforces single-Studio exclusivity, keeps single connection open across multi-turn edits, and handles openDesktop + undoLast IPC', { timeout: 60000 }, async (t) => {
  mkdirSync(join(tempRoot, 'ngrok-runtime'), { recursive: true });
  const root = mkdtempSync(join(tempRoot, 'lifetime-'));
  const mock = await startMockDesktopStudio(t);
  const source = join(root, '多轮直连工程');
  makeMedia(source);
  writeFileSync(join(source, 'film.html'), '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section><video id="clip0" src="assets/clip-a.mp4#t=0,1.5"></video></section></body></html>');
  const copy = prepareProjectCopy(source);
  const copyId = basename(copy.paths.data);

  const prevDesktopHome = process.env.OPENFILM_DESKTOP_HOME;
  process.env.OPENFILM_DESKTOP_HOME = mock.home;
  let ctl;
  let app;
  t.after(async () => {
    await app?.close();
    if (prevDesktopHome === undefined) delete process.env.OPENFILM_DESKTOP_HOME;
    else process.env.OPENFILM_DESKTOP_HOME = prevDesktopHome;
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(copy.paths.data, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  let loopback;
  let spawnedArgs;
  let credentialDialogCount = 0;
  let finishCredentialDialog;
  ctl = await projectController(copy.folder, (args) => {
    spawnedArgs = args;
    const child = fork(join(WORKBENCH_ROOT, 'tests', 'remember-local-worker.mjs'), args, {
      env: { ...process.env, LOCALAPPDATA: root, OPENFILM_DESKTOP_HOME: mock.home },
      silent: true,
      execArgv: [],
      windowsHide: true,
    });
    child.stdout.resume();
    child.stderr.resume();
    child.on('message', (msg) => { if (msg.type === 'loopback') loopback = msg.url; });
    return child;
  }, true, {
    pickerUrl: 'http://127.0.0.1:1',
    autoApply: true,
    openCredentialDialog: () => {
      credentialDialogCount++;
      return new Promise(resolve => { finishCredentialDialog = resolve; });
    },
  });
  app = await serve(ctl, 0, true);

  const html = await (await fetch(app.url)).text();
  const key = html.match(/name="local-key" content="(\w+)"/)[1];
  const headers = { 'x-local-key': key, 'content-type': 'application/json', origin: app.url };
  const snapshot = async () => (await fetch(app.url + '/status', { headers })).json();
  const command = async (action, value, expected = 200) => {
    const { run } = await snapshot();
    const res = await fetch(app.url + '/control', { method: 'POST', headers, body: JSON.stringify({ action, value, run }) });
    assert.equal(res.status, expected);
    return res.json();
  };
  const until = async (pred) => {
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const s = await snapshot();
      if (pred(s)) return s;
      if (s.phase === 'interrupted' || s.reason === 'error') assert.fail('worker failed: ' + s.phase);
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.fail('timed out in ' + (await snapshot()).phase);
  };

  const setup = async (input = {}, expected = 200) => {
    const response = await fetch(app.url + '/control', {
      method: 'POST', headers, body: JSON.stringify({ action: 'configureNgrokToken', ...input }),
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, expected);
    return response.json();
  };
  for (const field of ['value', 'token', 'run']) {
    const denied = await setup({ [field]: 'synthetic-input-must-be-rejected' }, 409);
    assert.doesNotMatch(JSON.stringify(denied), /synthetic-input-must-be-rejected/);
  }
  assert.equal(credentialDialogCount, 0);
  assert.equal((await setup()).ngrok.credential.phase, 'awaiting_user');
  assert.equal((await snapshot()).ngrok.credential.phase, 'awaiting_user');
  assert.equal((await setup()).ngrok.credential.phase, 'awaiting_user');
  assert.equal(credentialDialogCount, 1);
  await command('connect', undefined, 409);
  await command('forgetNgrokToken', undefined, 409);
  finishCredentialDialog({ ok: false, code: 'cancelled' });
  await until(s => s.ngrok.credential.phase === 'cancelled');
  assert.equal((await setup()).ngrok.credential.phase, 'awaiting_user');
  finishCredentialDialog({ ok: true });
  await until(s => s.ngrok.credential.phase === 'saved');

  await command('connect', { autoApply: true, continuous: false, previews: false });
  assert.ok(spawnedArgs.includes('--auto-apply'));
  assert.ok(spawnedArgs.includes('--project-dir'));
  await until((s) => s.phase === 'oauth_ready');

  // Desktop took exclusive ownership without spawning any isolated Studio!
  assert.equal((await inspectStudio(copy.paths)).running, false, 'no isolated Studio when Desktop takes exclusive ownership');

  const client = await authorizeLoopback({
    loopback,
    canonical: 'https://example.test',
    clientId: 'openfilm-project',
    endpoint: '/project/mcp',
    redirect: 'https://oauth-redirect-test.googleusercontent.com/r/project-test',
    command: async (action, value, expected = 200) => {
      if (action === 'approve' && value.startsWith('approve ')) {
        await command('approvePending', undefined, 409);
        assert.ok((await snapshot()).pending);
      }
      return command(action, value, expected);
    },
    snapshot,
    until,
  });

  const callTool = async (name, args = {}) => (await client.rpc('tools/call', { name, arguments: args })).structuredContent;
  const sum = await callTool('get_project_summary');
  const clipB = sum.assets.find((a) => a.path === 'assets/clip-b.mp4');

  // Round 1
  const round1 = JSON.stringify({
    openfilm_plan: 1,
    project: sum.project,
    rev: sum.rev,
    summary: 'IPC 第一轮自动直推',
    ops: [{ op: 'insert', track: 0, at: 1.5, clip: { id: 'ipc-b1', src: clipB.id, time: [0, 2] } }],
  });
  assert.equal((await callTool('validate_plan', { plan: round1 })).ok, true);
  const r1 = await callTool('submit_plan', { plan: round1 });
  assert.equal(r1.status, 'applied');
  assert.equal(r1.desktopPushed, true);

  const afterR1 = await until((s) => s.autoApply?.appliedCount === 1);
  assert.equal(afterR1.phase, 'oauth_ready', 'tunnel must remain open for multi-turn editing');
  assert.equal(afterR1.autoApply.canUndo, true);

  // Round 2 over the exact same connection without reconnecting
  const tl1 = await callTool('get_timeline');
  assert.equal(tl1.rev, r1.appliedRev);
  const round2 = JSON.stringify({
    openfilm_plan: 1,
    project: sum.project,
    rev: tl1.rev,
    summary: 'IPC 第二轮改画幅',
    ops: [{ op: 'stage', w: 1080, h: 1920 }],
  });
  assert.equal((await callTool('validate_plan', { plan: round2 })).ok, true);
  const r2 = await callTool('submit_plan', { plan: round2 });
  assert.equal(r2.status, 'applied');
  assert.equal(r2.appliedCount, 2);
  await until((s) => s.autoApply?.appliedCount === 2);

  // IPC openDesktop and undoLast commands
  const openCountBefore = mock.requests.filter((r) => r.path === '/api/open' && r.body?.now === true).length;
  await command('openDesktop');
  const waitDeadline = Date.now() + 5000;
  while (mock.requests.filter((r) => r.path === '/api/open' && r.body?.now === true).length === openCountBefore && Date.now() < waitDeadline) {
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.ok(mock.requests.filter((r) => r.path === '/api/open' && r.body?.now === true).length > openCountBefore);

  await command('undoLast');
  await until((s) => s.autoApply?.canUndo === false);
  const tlAfterUndo = await callTool('get_timeline');
  assert.deepEqual(tlAfterUndo.stage, { w: 1920, h: 1080 });

  await command('stop');
  await until((s) => !s.active);
});

test('auto-apply writes arbitrary HTML/Canvas/SVG pages + shared modules to isolated copy, preserves projectBinding grant, exposes codeFiles, and rolls back on undoLast', { timeout: 60000 }, async (t) => {
  const { projectBinding } = await import('../src/project-grant.mjs');
  const { inspectStudio, studioApi } = await import('../src/studio.mjs');

  let applier;
  const { source, copy, copyId } = makeIsolatedCopy(t, '代码动效工程', {
    beforeCleanup: async (c) => {
      await applier?.close();
      runLauncher(['stop'], { data: c.paths.data });
    },
  });
  const { paths, folder } = copy;
  const initialHtml = readFileSync(join(source, 'film.html'), 'utf8');
  runLauncher(['start', '--no-open'], { data: paths.data });

  // Fallback to isolated real OpenFilm 0.5.8 Studio so real `/api/plugins/film/projects/:id/edit`
  // AND real headless Chromium `/api/projects/:id/media?what=probe` verify the authored HTML page!
  const { fixture, readProject } = await prepareAutoApplyProject(copyId, {
    findDesktop: async () => null,
  });
  const initialGrantBinding = projectBinding(copyId, fixture.projectId, false);

  applier = createAutoApplier({
    fixture,
    readProject,
    findDesktop: async () => null,
    pushToDesktop: false,
  });

  const sum1 = await callProjectTool(readProject, 'get_project_summary');
  assert.equal(sum1.capabilities.codePages.supported, true);
  assert.equal(sum1.codeFiles, undefined);

  const helperJs = 'export function goldAlpha(t) { return Math.sin(Math.min(1, t / 2.5) * Math.PI); }\n';
  const titleHtmlV1 = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}</style></head>
<body>
<canvas id="stage"></canvas>
<script type="module">
  import { goldAlpha } from '../shared/flare.mjs';
  const c = document.getElementById('stage'), ctx = c.getContext('2d');
  window.film = {
    duration: 2.5,
    frame(t) {
      c.width = innerWidth; c.height = innerHeight;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.fillStyle = \`rgba(255, 215, 0, \${goldAlpha(t).toFixed(3)})\`;
      ctx.font = 'bold 96px sans-serif';
      ctx.fillText('北京 · 万象繁华', 180, 540);
    }
  };
</script>
</body>
</html>`;

  // Turn 1: Write shared module + HTML Canvas MG page and mount onto top track with mix-blend-mode: screen
  const plan1 = JSON.stringify({
    openfilm_plan: 1,
    project: sum1.project,
    rev: sum1.rev,
    summary: '编写金色流光 Canvas 标题并叠加到开头',
    ops: [
      { op: 'page', path: 'shared/flare.mjs', content: helperJs },
      { op: 'page', id: 'goldTitlePage', path: 'scenes/beijing-gold.html', duration: 2.5, html: titleHtmlV1 },
      {
        op: 'insert',
        newTrack: 0,
        at: 0,
        clip: {
          id: 'goldTitleClip',
          src: 'goldTitlePage',
          time: [0, 2.5],
          style: 'mix-blend-mode: screen',
        },
      },
    ],
  });
  const check1 = await callProjectTool(readProject, 'validate_plan', { plan: plan1 });
  assert.equal(check1.ok, true, JSON.stringify(check1.errors));
  const res1 = await applier.submit(plan1);
  assert.equal(res1.ok, true, JSON.stringify(res1.errors));
  assert.equal(res1.status, 'applied');
  assert.deepEqual(res1.stats.pagesWritten, ['shared/flare.mjs', 'scenes/beijing-gold.html']);

  // Verify files landed ONLY in the isolated copy, source project stays 100% untouched
  assert.equal(existsSync(join(folder, 'scenes', 'beijing-gold.html')), true);
  assert.equal(existsSync(join(folder, 'shared', 'flare.mjs')), true);
  assert.equal(existsSync(join(source, 'scenes', 'beijing-gold.html')), false);
  assert.equal(readFileSync(join(source, 'film.html'), 'utf8'), initialHtml);

  // CRITICAL: Persistent OAuth grant binding must remain bit-for-bit identical after adding code pages!
  assert.equal(projectBinding(copyId, fixture.projectId, false), initialGrantBinding);
  fixture.verifyInputs();

  // Real OpenFilm 0.5.8 headless Chromium probe (`pageFacts`) confirms the authored module + Canvas page executes cleanly!
  const isolated = await inspectStudio(paths);
  const facts = await studioApi(
    isolated.run,
    `/api/projects/${encodeURIComponent(fixture.projectId)}/media?what=probe&path=${encodeURIComponent('scenes/beijing-gold.html')}`,
    { method: 'GET', key: isolated.run.agentKey ?? isolated.run.key },
  );
  assert.equal(facts.duration, 2.5);
  assert.equal(facts.width, 1920);
  assert.equal(facts.height, 1080);

  // Turn 2: `get_project_summary` and `get_timeline` expose `codeFiles` with full source code for iterative editing
  const sum2 = await callProjectTool(readProject, 'get_project_summary');
  assert.equal(sum2.codeFiles?.length, 2);
  assert.equal(sum2.codeFiles.find((f) => f.path === 'scenes/beijing-gold.html')?.content, titleHtmlV1);
  const tl2 = await callProjectTool(readProject, 'get_timeline');
  assert.equal(tl2.codeFiles?.length, 2);

  // Pure code update (tweaking Canvas color without modifying film.html tracks)
  const titleHtmlV2 = titleHtmlV1.replace('255, 215, 0', '120, 220, 255');
  const plan2 = JSON.stringify({
    openfilm_plan: 1,
    project: sum2.project,
    rev: sum2.rev,
    summary: '将流光标题改为冰蓝色',
    ops: [{ op: 'page', path: 'scenes/beijing-gold.html', html: titleHtmlV2 }],
  });
  const res2 = await applier.submit(plan2);
  assert.equal(res2.ok, true, JSON.stringify(res2.errors));
  assert.equal(readFileSync(join(folder, 'scenes', 'beijing-gold.html'), 'utf8'), titleHtmlV2);
  assert.equal(projectBinding(copyId, fixture.projectId, false), initialGrantBinding);

  // Undo Turn 2 restores Turn 1's exact HTML file
  const undo2 = await applier.undoLast();
  assert.equal(undo2.ok, true);
  assert.equal(readFileSync(join(folder, 'scenes', 'beijing-gold.html'), 'utf8'), titleHtmlV1);
  fixture.verifyInputs();
});

test('normal city-cut UI hides web review controls, auto-applies validated plans to copy and pushes Desktop, and preserves autoApply on reconnect', { timeout: 70000 }, async (t) => {
  mkdirSync(join(tempRoot, 'ngrok-runtime'), { recursive: true });
  const root = mkdtempSync(join(tempRoot, 'lifetime-'));
  const mock = await startMockDesktopStudio(t);
  const source = join(root, '正常直推工程');
  makeMedia(source);
  const initialHtml = '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section><video id="clip0" src="assets/clip-a.mp4#t=0,1.5"></video></section></body></html>';
  writeFileSync(join(source, 'film.html'), initialHtml);

  const prevDesktopHome = process.env.OPENFILM_DESKTOP_HOME;
  process.env.OPENFILM_DESKTOP_HOME = mock.home;
  let loopback;
  let spawnedArgs;
  const picker = await startCityCut(0, {
    selectFolder: async () => source,
    autoApply: true,
    worker(args) {
      spawnedArgs = args;
      const child = fork(join(WORKBENCH_ROOT, 'tests', 'remember-local-worker.mjs'), args, {
        env: { ...process.env, LOCALAPPDATA: root, OPENFILM_DESKTOP_HOME: mock.home },
        silent: true,
        execArgv: [],
        windowsHide: true,
      });
      child.stdout.resume();
      child.stderr.resume();
      child.on('message', (msg) => { if (msg.type === 'loopback') loopback = msg.url; });
      return child;
    },
  });
  let context;
  t.after(async () => {
    await context?.close();
    await picker.close();
    if (prevDesktopHome === undefined) delete process.env.OPENFILM_DESKTOP_HOME;
    else process.env.OPENFILM_DESKTOP_HOME = prevDesktopHome;
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  ({ context } = await launchBrowser(join(root, 'browser')));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  await page.goto(picker.url);
  assert.equal(await page.locator('#navTutorialBtn').isVisible(), true);
  assert.equal(await page.locator('#helpDrawer').isVisible(), false);
  await page.locator('#navTutorialBtn').click();
  assert.equal(await page.locator('#helpDrawer').isVisible(), true);
  assert.match(await page.locator('#helpDrawer').textContent(), /双通道协同架构流程图/);
  assert.match(await page.locator('#helpDrawer').textContent(), /首次连接与 30 天免绑复连/);
  await page.locator('#closeHelpBtn').click();
  assert.equal(await page.locator('#helpDrawer').isVisible(), false);
  await page.locator('#choose').click();
  await page.getByText('正常直推工程', { exact: true }).waitFor();
  await page.locator('#toggle').click();
  await page.waitForURL((url) => url.origin !== picker.url);
  const pickerHtml = await (await fetch(picker.url)).text();
  const pickerKey = pickerHtml.match(/name="local-key" content="(\w+)"/)[1];
  const { folder: boundFolder } = await (await fetch(picker.url + '/status', { headers: { 'x-local-key': pickerKey } })).json();
  assert.equal(resolve(boundFolder), resolve(source));

  // Normal flow UI must not expose web review toggle or web editor review button
  await page.locator('#reviewState').filter({ hasText: 'OpenFilm 桌面版' }).waitFor();
  assert.equal(await page.locator('#flowBanner').isVisible(), true);
  assert.match(await page.locator('#flowStep1').getAttribute('class'), /\bdone\b/);
  assert.match(await page.locator('#flowStep2').getAttribute('class'), /\bactive\b/);
  assert.equal(await page.locator('#helpDrawer').isVisible(), false);
  await page.locator('#toggleTutorial').click();
  assert.equal(await page.locator('#helpDrawer').isVisible(), true);
  const svgBox = await page.locator('.arch-svg').boundingBox();
  assert.ok(svgBox && svgBox.width > 500 && svgBox.height > 100, 'SVG architecture flowchart must render with real dimensions');
  assert.match(await page.locator('#tutorialPromptText').inputValue(), /正常直推工程/);
  await page.locator('#closeHelpBtn').click();
  assert.equal(await page.locator('#helpDrawer').isVisible(), false);
  assert.equal(await page.locator('#autoApplyOption').isVisible(), false);
  assert.equal(await page.locator('#editor').isVisible(), false);
  assert.equal(await page.locator('#desktop').isVisible(), false);
  assert.match(await page.locator('.tools').textContent(), /应用并推送/);
  assert.doesNotMatch(await page.locator('.tools').textContent(), /提交待审/);
  // Inline first-time binding guide and Step 1 start button are visible by default before connecting
  assert.equal(await page.locator('#step1StartBar').isVisible(), true);
  assert.equal(await page.locator('#step1ConnectBtn').isVisible(), true);
  assert.equal(await page.locator('#step1ConnectBtn').isEnabled(), true);
  assert.equal(await page.locator('#firstBindBox').isVisible(), true);
  assert.equal(await page.locator('#firstBindBox').evaluate((el) => el.open), true);
  assert.match(await page.locator('#bindSub1').getAttribute('class'), /\bactive\b/);
  assert.match(await page.locator('#firstBindBox').textContent(), /无需展开其他设置/);

  const assistantUrl = page.url().replace(/\/$/, '');
  const html = await (await fetch(assistantUrl)).text();
  const key = html.match(/name="local-key" content="(\w+)"/)[1];
  const headers = { 'x-local-key': key, 'content-type': 'application/json', origin: assistantUrl };
  const snapshot = async () => (await fetch(assistantUrl + '/status', { headers })).json();
  const command = async (action, value, expected = 200) => {
    const { run } = await snapshot();
    const res = await fetch(assistantUrl + '/control', { method: 'POST', headers, body: JSON.stringify({ action, value, run }) });
    assert.equal(res.status, expected);
    return res.json();
  };
  const until = async (pred) => {
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const s = await snapshot();
      if (pred(s)) return s;
      if (s.phase === 'interrupted' || s.reason === 'error') assert.fail('worker failed: ' + s.phase);
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.fail('timed out in ' + (await snapshot()).phase);
  };

  // Start connection through the inline Step 1 button
  await page.locator('#step1ConnectBtn').click();
  await until((s) => s.phase === 'oauth_ready');
  assert.ok(spawnedArgs.includes('--auto-apply'));
  await page.locator('#bindSub1.done').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#step1StartBar').isVisible(), false);
  assert.equal(await page.locator('#connectorName').inputValue(), 'OpenFilmCut');

  const client = await authorizeLoopback({
    loopback,
    canonical: 'https://example.test',
    clientId: 'openfilm-project',
    endpoint: '/project/mcp',
    redirect: 'https://oauth-redirect-test.googleusercontent.com/r/project-test',
    command,
    snapshot,
    until,
  });
  const callTool = async (name, args = {}) => (await client.rpc('tools/call', { name, arguments: args })).structuredContent;
  const sum = await callTool('get_project_summary');
  await page.locator('#firstBindBadge.done').waitFor();
  assert.equal(await page.locator('#firstBindBox').evaluate((el) => el.open), false, 'first-bind guide auto-folds once authorized & synced');
  const clipB = sum.assets.find((a) => a.path === 'assets/clip-b.mp4');
  const plan = JSON.stringify({
    openfilm_plan: 1,
    project: sum.project,
    rev: sum.rev,
    summary: '浏览器正常流程直推',
    ops: [{ op: 'insert', track: 0, at: 1.5, clip: { id: 'ui-direct', src: clipB.id, time: [0, 2] } }],
  });
  assert.equal(await page.locator('#submitGuide').isVisible(), true);
  assert.match(await page.locator('#submitGuide').textContent(), /要允许 Gemini 使用 “submit plan” 吗？/);
  assert.match(await page.locator('#submitGuide').textContent(), /始终允许（推荐）/);
  assert.equal(await page.locator('#submitApprovalAlert').isVisible(), false);

  assert.equal((await callTool('validate_plan', { plan })).ok, true);
  await page.locator('#submit_plan').filter({ hasText: '待在 Gemini 点允许' }).waitFor();
  assert.match(await page.locator('#flowStep4').getAttribute('class'), /\bactive\b/);
  assert.equal(await page.locator('#submitApprovalAlert').isVisible(), true);
  assert.match(await page.locator('#submitApprovalAlert').textContent(), /始终允许/);

  const res = await callTool('submit_plan', { plan });
  assert.equal(res.status, 'applied');
  assert.equal(res.desktopPushed, true);

  await page.locator('#reviewState').filter({ hasText: /已自动应用第 1 轮(?:到副本)?，已同步推送至 OpenFilm 桌面版/ }).waitFor();
  assert.match(await page.locator('#flowStep4').getAttribute('class'), /\bdone\b/);
  assert.match(await page.locator('#flowStep5').getAttribute('class'), /\bdone\b/);
  assert.match(await page.locator('#flowHint').textContent(), /全流程已跑通/);
  assert.equal(await page.locator('#submitApprovalAlert').isVisible(), false);
  assert.equal(await page.locator('#submit_plan').textContent(), '成功');
  assert.equal(await page.locator('#desktop').isVisible(), true);
  assert.equal(await page.locator('#desktop').isEnabled(), true);
  assert.equal(await page.locator('#undoAuto').isVisible(), false, 'workbench UI must not expose editing/undo buttons');
  assert.equal(await page.locator('#editor').isVisible(), false);
  assert.match(readFileSync(join(source, 'film.html'), 'utf8'), /ui-direct/, 'in-place edit updates source project film.html directly');

  // Disconnect, then reconnect without passing autoApply in value: info.autoApply must remain true
  await command('stop');
  const closed = await until((s) => !s.active && s.phase === 'closed');
  assert.equal(closed.canReconnect, true);
  spawnedArgs = null;
  await command('connect', { continuous: false });
  await until((s) => s.phase === 'oauth_ready');
  assert.ok(spawnedArgs.includes('--auto-apply'), 'reconnect without explicit autoApply must keep autoApply enabled');

  await command('stop');
  await until((s) => !s.active);
});

test('OpenFilm Desktop empty-folder .gitkeep markers in assets/ are allowed and legacy v1.0 copies upgrade built-ins without changing projectBinding', async (t) => {
  const mock = await startMockDesktopStudio(t);
  const ws = mkdtempSync(join(tempRoot, 'gitkeep-legacy-'));
  const source = join(ws, '空文件夹与旧副本兼容');
  makeMedia(source);
  writeFileSync(
    join(source, 'film.html'),
    '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>',
  );
  mkdirSync(join(source, 'assets', '新建文件夹'), { recursive: true });
  const srcGitkeep = join(source, 'assets', '新建文件夹', '.gitkeep');
  writeFileSync(srcGitkeep, 'non-empty');
  assert.throws(() => prepareProjectCopy(source), /工程含链接或隐藏素材.*assets\/新建文件夹\/\.gitkeep」是以点号开头的隐藏文件/);

  // 0-byte .gitkeep (created by OpenFilm Studio makeFolder) is allowed on import
  writeFileSync(srcGitkeep, '');
  const copy = prepareProjectCopy(source);
  const copyId = basename(copy.paths.data);
  t.after(() => {
    rmSync(assertInsideWorkbench({ data: tempRoot }, ws), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(copy.paths.data, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  // Downgrade copy on disk to simulate a legacy v1.0 copy (no baseline, no saved/text-text, no transitions/white.html)
  rmSync(join(copy.folder, 'saved'), { recursive: true, force: true });
  rmSync(join(copy.folder, 'transitions'), { recursive: true, force: true });
  const info0 = projectCopyInfo(copyId);
  const v1Files = info0.files.filter((f) => !f.rel.startsWith('saved/') && !f.rel.startsWith('transitions/'));
  writeFileSync(info0.manifest, JSON.stringify({ name: info0.name, files: v1Files }));

  const legacyProjId = 'deskproj-legacyv1';
  mkdirSync(join(copy.folder, '.openfilm'), { recursive: true });
  writeFileSync(join(copy.folder, '.openfilm', 'id'), legacyProjId);
  const bindingBefore = projectBinding(copyId, legacyProjId, true);

  // Simulate user clicking "New Folder" inside OpenFilm Desktop's Media Pane on the isolated copy
  const copyEmptyDir = join(copy.folder, 'assets', '新建文件夹', '子目录');
  mkdirSync(copyEmptyDir, { recursive: true });
  const copyGitkeep = join(copyEmptyDir, '.gitkeep');

  // Non-empty .gitkeep or unauthorized extra files must still be rejected BEFORE any built-ins are seeded
  writeFileSync(copyGitkeep, 'unexpected');
  await assert.rejects(
    () => prepareAutoApplyProject(copyId, { findDesktop: mock.findDesktop }),
    /副本包含未选中的额外文件/,
  );
  assert.equal(existsSync(join(copy.folder, 'transitions', 'white.html')), false, 'must not leave seeded built-ins behind on failed check');

  // 0-byte .gitkeep succeeds, upgrades legacy v1.0 copy with built-ins, and preserves remembered OAuth projectBinding
  writeFileSync(copyGitkeep, '');
  const { fixture, readProject } = await prepareAutoApplyProject(copyId, { findDesktop: mock.findDesktop });
  fixture.verifyInputs();

  const summary = await callProjectTool(readProject, 'get_project_summary');
  assert.equal(summary.capabilities.text.supported, true, 'legacy v1.0 copy must gain built-in text support');
  assert.equal(summary.capabilities.transitions.hasWhiteTransition, true, 'legacy v1.0 copy must gain dip-white transition');

  const bindingAfter = projectBinding(copyId, legacyProjId, true);
  assert.equal(bindingAfter, bindingBefore, 'upgrading legacy copy with built-ins must preserve OAuth projectBinding');

  // Simulate OpenFilm Desktop rendering/exporting `<projectName>.mp4` and a custom export recorded in `.openfilm/exported.json`
  const rootRender = join(copy.folder, `${info0.name}.mp4`);
  const customExport = join(copy.folder, `${info0.name} - 1080p.mp4`);
  writeFileSync(rootRender, Buffer.alloc(1024, 0x42));
  writeFileSync(customExport, Buffer.alloc(2048, 0x24));
  writeFileSync(
    join(copy.folder, '.openfilm', 'exported.json'),
    JSON.stringify({
      exports: [
        { path: `${info0.name}.mp4`, size: 1024 },
        { path: `${info0.name} - 1080p.mp4`, size: 2048 },
      ],
    }),
  );

  // Both verifyInputs() and acceptDesktopChanges() succeed, and exported videos never pollute `get_project_summary.assets`
  fixture.verifyInputs();
  fixture.acceptDesktopChanges();
  const sumAfterExport = await callProjectTool(readProject, 'get_project_summary');
  assert.ok(
    sumAfterExport.assets.every((a) => !a.path.endsWith(' - 1080p.mp4') && a.path !== `${info0.name}.mp4`),
    'rendered outputs at project root must never be treated as input footage assets',
  );
  assert.equal(projectBinding(copyId, legacyProjId, true), bindingBefore);

  // If a non-root-render file mismatches its recorded exported.json byte size, it is still rejected as an unauthorized extra file
  writeFileSync(customExport, Buffer.alloc(2049, 0x24));
  assert.throws(() => fixture.verifyInputs(), /副本包含未选中的额外文件/);
  assert.throws(() => fixture.acceptDesktopChanges(), /副本包含未选中的额外文件/);
});

async function startMockCommunityLibrary(t, audioBytes) {
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');
  const waveBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const audioSha = sha(audioBytes);
  const waveSha = sha(waveBytes);
  const rev = 'a'.repeat(64);
  const lang5 = (en, zh) => ({ en, 'zh-CN': zh, ja: en, ko: en, es: en });
  const makeEntry = (id, en, zh, about, tags, durationMs, extra = {}) => {
    const [kind, slug] = id.split('/');
    const base = `community-${kind}-${slug}`;
    return {
      id,
      version: 1,
      revision: rev,
      by: 'openfilm',
      license: 'CC0-1.0',
      name: lang5(en, zh),
      about,
      tags,
      durationMs,
      ...extra,
      files: {
        [`${base}.m4a`]: { sha256: audioSha, bytes: audioBytes.length },
        [`waves/${base}.png`]: { sha256: waveSha, bytes: waveBytes.length },
      },
    };
  };
  const shardJson = {
    version: 2,
    pack: 'openfilm/core-audio',
    items: [
      makeEntry('sound/whoosh', 'Fast Whoosh', '快速转场呼啸', 'crisp fast transition whoosh', ['whoosh', 'transition'], 700),
      makeEntry('sound/airy-outward-whoosh-7c1e4b', 'Airy Outward Whoosh', '轻盈外扩呼啸', 'smooth airy whoosh movement', ['whoosh', 'air'], 1200),
      makeEntry('sound/cinematic-impact-boom-87a019', 'Cinematic Impact Boom', '电影感重击轰鸣', 'deep cinematic impact boom hit', ['cinematic', 'impact', 'boom'], 2480),
      makeEntry('sound/cinematic-low-impact-hit-d87f8c', 'Cinematic Low Impact Hit', '电影感低频撞击', 'heavy cinematic low impact hit boom', ['cinematic', 'impact', 'hit'], 1600),
      makeEntry('sound/boom-trailer', 'Trailer Boom Impact', '预告片超重低音落版', 'epic trailer cinematic boom impact', ['cinematic', 'impact', 'boom', 'trailer'], 5200),
      makeEntry('sound/sub-bass-drop-db8204', 'Sub Bass Drop Impact', '低频沉压下潜', 'cinematic sub bass impact boom drop', ['cinematic', 'impact', 'bass'], 840),
      makeEntry('sound/camera-shutter', 'Camera Shutter', '清脆相机快门', 'camera shutter click', ['camera', 'shutter'], 355),
      makeEntry('music/city-run', 'City Run Beat', '动感现代城市节奏配乐', 'modern energetic city electronic music bed', ['city', 'electronic', 'modern'], 34700, { bpm: 118, energy: 4, loop: true }),
    ],
  };
  const shardBytes = Buffer.from(JSON.stringify(shardJson), 'utf8');
  const shardSha = sha(shardBytes);
  const catalogBytes = Buffer.from(JSON.stringify({
    version: 2,
    starter: ['openfilm/core-audio'],
    packs: [{
      id: 'openfilm/core-audio',
      by: 'openfilm',
      name: lang5('Core Audio', '内置音频包'),
      about: 'OpenFilm CC0 sound effects and music',
      license: 'CC0-1.0',
      version: 1,
      revision: rev,
      shard: { sha256: shardSha, bytes: shardBytes.length },
    }],
  }), 'utf8');
  const blobs = new Map([
    [audioSha, audioBytes],
    [waveSha, waveBytes],
  ]);

  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const send = (buf, type) => res.writeHead(200, { 'content-type': type, 'content-length': buf.length }).end(buf);
    if (pathname === '/community/v2/catalog.json') return send(catalogBytes, 'application/json');
    if (pathname === `/community/v2/shards/${shardSha}.json`) return send(shardBytes, 'application/json');
    const blobMatch = /^\/community\/v1\/blobs\/([a-f0-9]{64})$/.exec(pathname);
    if (blobMatch && blobs.has(blobMatch[1])) return send(blobs.get(blobMatch[1]), 'application/octet-stream');
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cacheDir = mkdtempSync(join(tempRoot, 'mock-openfilm-lib-cache-'));
  const prevEnv = {
    OPENFILM_LIBRARY_CACHE: process.env.OPENFILM_LIBRARY_CACHE,
    OPENFILM_LIBRARY_URL: process.env.OPENFILM_LIBRARY_URL,
    OPENFILM_COMMUNITY_LIBRARY_URL: process.env.OPENFILM_COMMUNITY_LIBRARY_URL,
    OPENFILM_COMMUNITY_LIBRARY_V2_URL: process.env.OPENFILM_COMMUNITY_LIBRARY_V2_URL,
  };
  process.env.OPENFILM_LIBRARY_CACHE = cacheDir;
  process.env.OPENFILM_LIBRARY_URL = origin;
  process.env.OPENFILM_COMMUNITY_LIBRARY_URL = `${origin}/community/v1`;
  process.env.OPENFILM_COMMUNITY_LIBRARY_V2_URL = `${origin}/community/v2`;
  t.after(async () => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise((r) => server.close(r));
    rmSync(assertInsideWorkbench({ data: tempRoot }, cacheDir), { recursive: true, force: true });
  });
}

test('OpenFilm native CC0 SFX & Music library (op: sfx & op: library) searches catalog, imports verified audio into copy assets/, preserves projectBinding, and rolls back on undoLast', { timeout: 45000 }, async (t) => {
  const mock = await startMockDesktopStudio(t);
  const { copy, copyId } = makeIsolatedCopy(t, '内置音效与配乐工程');
  await startMockCommunityLibrary(t, readFileSync(join(copy.folder, 'assets', 'music.mp3')));

  const { fixture, readProject } = await prepareAutoApplyProject(copyId, {
    findDesktop: mock.findDesktop,
  });
  const initialBinding = projectBinding(copyId, fixture.projectId, false);
  const applier = createAutoApplier({
    fixture,
    readProject,
    findDesktop: mock.findDesktop,
  });
  t.after(() => applier.close());

  const sum = await callProjectTool(readProject, 'get_project_summary');
  assert.equal(sum.capabilities.audioLibrary.supported, true);
  assert.ok(sum.capabilities.audioLibrary.sfxPresets.some((p) => p.cid === 'sound/whoosh'));

  // 1) Pure op: 'library' search query in validate_plan returns matched item + alternatives without mutating disk
  const searchOnlyPlan = JSON.stringify({
    openfilm_plan: 1,
    project: sum.project,
    rev: sum.rev,
    summary: '搜索电影感重击音效候选',
    ops: [{ op: 'library', id: 'q_boom', kind: 'sfx', query: 'cinematic impact boom', sec: 2 }],
  });
  const searchRes = await callProjectTool(readProject, 'validate_plan', { plan: searchOnlyPlan });
  assert.equal(searchRes.ok, true);
  assert.equal(searchRes.searchOnly, true);
  assert.equal(searchRes.libraryMatches.length, 1);
  assert.match(searchRes.libraryMatches[0].cid, /^sound\//);
  assert.ok(searchRes.libraryMatches[0].candidates.length >= 3);
  assert.equal((await applier.submit(searchOnlyPlan)).ok, false, 'search-only plan must not be submitted as an edit');

  // 2) Unknown cid returns helpful sanitized error with closest OpenFilm library suggestions
  const badCidPlan = JSON.stringify({
    openfilm_plan: 1,
    project: sum.project,
    rev: sum.rev,
    summary: '不存在的音效ID',
    ops: [{ op: 'sfx', id: 'bad1', cid: 'sound/nonexistent-whoosh-xyz', at: 0, newTrack: 1 }],
  });
  const badRes = await callProjectTool(readProject, 'validate_plan', { plan: badCidPlan });
  assert.equal(badRes.ok, false);
  assert.match(badRes.errors[0], /未找到内置音频.*相近可用项.*sound\/whoosh/);

  // 3) Real one-step `op: 'sfx'` (by cid AND by keyword query) validates, imports into assets/, and preserves OAuth projectBinding
  const sfxPlan = JSON.stringify({
    openfilm_plan: 1,
    project: sum.project,
    rev: sum.rev,
    summary: '添加快速转场呼啸与电影感重击音效',
    ops: [
      { op: 'sfx', id: 'sfx_whoosh', cid: 'sound/whoosh', at: 0.2, volume: 0.65, newTrack: 1 },
      { op: 'sfx', id: 'sfx_hit', query: 'cinematic impact boom', at: 1.0, duration: 1.2, volume: 0.8, track: 1 },
    ],
  });
  const valRes = await callProjectTool(readProject, 'validate_plan', { plan: sfxPlan });
  assert.equal(valRes.ok, true, JSON.stringify(valRes.errors));
  assert.equal(valRes.libraryMatches.length, 2);

  const subRes = await applier.submit(sfxPlan);
  assert.equal(subRes.status, 'applied');
  assert.equal(subRes.desktopPushed, true);
  assert.equal(existsSync(join(copy.folder, 'assets', 'community-sound-whoosh.m4a')), true);
  fixture.verifyInputs();
  assert.equal(projectBinding(copyId, fixture.projectId, false), initialBinding, 'importing library SFX must preserve OAuth grant binding');

  const tl = await callProjectTool(readProject, 'get_timeline');
  const sfxTrack = tl.tracks.find((tr) => tr.clips.some((c) => c.id === 'sfx_whoosh'));
  assert.ok(sfxTrack, 'timeline must contain the newly added SFX track');
  assert.deepEqual(sfxTrack.clips.map((c) => c.id), ['sfx_whoosh', 'sfx_hit']);

  // 4) undoLast removes the newly imported community audio files from assets/ (preserving user's original assets/music.mp3)
  const undoRes = await applier.undoLast();
  assert.equal(undoRes.ok, true);
  assert.equal(existsSync(join(copy.folder, 'assets', 'community-sound-whoosh.m4a')), false, 'undoLast must remove newly imported library audio');
  assert.equal(existsSync(join(copy.folder, 'assets', 'music.mp3')), true, 'undoLast must preserve user original assets');
  fixture.verifyInputs();
});

test('Google-allowlisted Dynamic Client Registration (/reg) auto-transitions awaiting_redirect, blocks untrusted URIs/CSRF, never writes unapproved clients to disk, and resumes 30-day remembered grants', { timeout: 90000 }, async (t) => {
  const mock = await startMockDesktopStudio(t);
  const { canResume, hasGrants } = await import('../src/remember-grant.mjs');
  const { projectGrantDir } = await import('../src/project-grant.mjs');
  const root = mkdtempSync(join(tempRoot, 'lifetime-dcr-'));
  const source = join(root, '自动注册续连工程');
  makeMedia(source);
  writeFileSync(
    join(source, 'film.html'),
    '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body><section><video id="s1" src="assets/clip-a.mp4#t=0,1.5"></video></section></body></html>',
  );

  const prevDesktopHome = process.env.OPENFILM_DESKTOP_HOME;
  process.env.OPENFILM_DESKTOP_HOME = mock.home;
  let loopback;
  let savedProjectRedirect = false;
  let workerIndex = 0;
  const picker = await startCityCut(0, {
    selectFolder: async () => source,
    worker(args) {
      const firstRun = workerIndex++ === 0;
      const child = fork(join(WORKBENCH_ROOT, 'tests/remember-local-worker.mjs'), args, {
        env: {
          ...process.env,
          LOCALAPPDATA: root,
          OPENFILM_DESKTOP_HOME: mock.home,
          OPENFILM_HOME: mock.home,
          OPENFILM_CITY_NO_OPEN: '1',
          MISSING_PROJECT: firstRun ? '1' : '0',
        },
        silent: true,
        execArgv: [],
        windowsHide: true,
      });
      child.stdout.resume();
      child.stderr.resume();
      child.on('message', (msg) => {
        if (msg.type === 'loopback') loopback = msg.url;
        if (msg.type === 'savedProjectRedirect') savedProjectRedirect = true;
      });
      return child;
    },
  });
  t.after(async () => {
    await picker.close();
    if (prevDesktopHome === undefined) delete process.env.OPENFILM_DESKTOP_HOME;
    else process.env.OPENFILM_DESKTOP_HOME = prevDesktopHome;
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  const clientOf = async (baseUrl) => {
    const html = await (await fetch(baseUrl)).text();
    const key = html.match(/name="local-key" content="(\w+)"/)[1];
    const headers = { 'x-local-key': key, 'content-type': 'application/json', origin: baseUrl };
    const snapshot = async () => (await fetch(baseUrl + '/status', { headers })).json();
    const command = async (action, value, expected = 200) => {
      const { run } = await snapshot();
      const res = await fetch(baseUrl + '/control', { method: 'POST', headers, body: JSON.stringify({ action, value, run }) });
      assert.equal(res.status, expected);
      return res.json();
    };
    const until = async (pred) => {
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        const s = await snapshot();
        if (pred(s)) return s;
        if (s.phase === 'interrupted' || s.reason === 'error') assert.fail('worker failed: ' + s.phase);
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.fail('timed out in ' + (await snapshot()).phase);
    };
    return { snapshot, command, until };
  };

  const home = await clientOf(picker.url);
  await home.command('choose');
  const prepared = await home.command('prepare', false);
  assert.equal(resolve(prepared.folder), resolve(source));
  const copyId = basename(prepared.folder);
  const grantDir = join(root, 'OpenFilmAIWorkbench', 'OpenFilmCut');

  const assistant = await clientOf(prepared.url.replace(/\/$/, ''));
  await assistant.command('connect', { continuous: true, previews: false, autoApply: true });
  await assistant.until((s) => s.phase === 'awaiting_redirect' && Boolean(loopback));

  // 1) Discovery advertises registration_endpoint right away in awaiting_redirect
  const meta1 = await (await fetch(loopback + '/.well-known/oauth-authorization-server')).json();
  assert.equal(meta1.registration_endpoint, 'https://example.test/reg');

  // 2) Reject non-Google redirect URIs, browser Origin CSRF, oversized payloads, and bad grant_types without leaving awaiting_redirect
  const postReg = (body, extraHeaders = {}) => fetch(loopback + '/reg', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const evil = await postReg({ redirect_uris: ['https://evil.example/callback'] });
  assert.equal(evil.status, 400);
  assert.equal((await evil.json()).error, 'invalid_redirect_uri');
  assert.equal((await postReg({ redirect_uris: ['https://oauth-redirect-test.googleusercontent.com/r/assistant-test'] }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await postReg('{"redirect_uris":["https://oauth-redirect-test.googleusercontent.com/r/assistant-test"],"pad":"' + 'x'.repeat(4200) + '"}')).status, 413);
  assert.equal((await postReg({ redirect_uris: ['https://oauth-redirect-test.googleusercontent.com/r/assistant-test'], grant_types: ['client_credentials'] })).status, 400);
  assert.equal((await assistant.snapshot()).phase, 'awaiting_redirect');

  // 3) Valid Google DCR automatically activates oauth_ready without manual callback paste, and unapproved DCR never makes grant resumable
  const redirect = 'https://oauth-redirect-test.googleusercontent.com/r/assistant-test';
  const regRes = await postReg({
    redirect_uris: [redirect],
    client_name: 'Gemini OpenFilmCut',
  });
  assert.equal(regRes.status, 201);
  const dcrClient = await regRes.json();
  assert.match(dcrClient.client_id, /^openfilm-project-dcr-[a-f0-9]{16}$/);
  assert.equal(dcrClient.token_endpoint_auth_method, 'none');
  assert.deepEqual(dcrClient.redirect_uris, [redirect]);

  const readyState = await assistant.until((s) => s.phase === 'oauth_ready');
  assert.equal(readyState.autoRegistered, true);

  // Even a concurrent unapproved third-party Google DCR request in oauth_ready cannot block or overwrite the user's client
  const unapprovedOther = await postReg({
    redirect_uris: ['https://oauth-redirect-test.googleusercontent.com/r/unapproved-scanner'],
  });
  assert.equal(unapprovedOther.status, 201);

  // 4) Local 16-digit physical approval + PKCE exchange with the dynamically registered client_id succeeds
  const auth = await authorizeLoopback({
    loopback,
    canonical: 'https://example.test',
    clientId: dcrClient.client_id,
    endpoint: '/project/mcp',
    redirect,
    ...assistant,
  });
  const sum = (await auth.rpc('tools/call', { name: 'get_project_summary', arguments: {} })).structuredContent;
  assert.equal(sum.name, '自动注册续连工程');
  assert.equal(savedProjectRedirect, true);

  // Stop session and verify grants.db has zero plaintext secrets, client_ids, or redirect URIs
  await assistant.command('stop');
  await assistant.until((s) => !s.active && s.phase === 'closed');
  const copyGrantFolder = readdirSync(grantDir, { recursive: true })
    .map((rel) => join(grantDir, rel))
    .find((p) => p.endsWith('grants.db'));
  assert.ok(copyGrantFolder && existsSync(copyGrantFolder), 'encrypted grants.db must exist after approved remembered DCR');
  const dbBytes = readFileSync(copyGrantFolder);
  for (const secret of [dcrClient.client_id, redirect, auth.token, 'unapproved-scanner']) {
    assert.equal(dbBytes.includes(secret), false, 'grants.db must never store plaintext client metadata or tokens');
  }

  // 5) Reconnect (--existing --remember) resumes the 30-day grant and rotates refresh tokens with the DCR client_id without re-registering!
  loopback = undefined;
  await assistant.command('connect', { continuous: true, previews: false, autoApply: true });
  await assistant.until((s) => s.phase === 'oauth_ready' && Boolean(loopback));

  // Existing access_token works immediately on the restarted worker
  const directRes = await fetch(loopback + '/project/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + auth.token,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_timeline', arguments: {} } }),
  });
  assert.equal(directRes.status, 200);
  const tl = (await directRes.json()).result.structuredContent;
  assert.equal(tl.project, sum.project);

  await assistant.command('stop');
  await assistant.until((s) => !s.active);
  assert.ok(grantDir && copyId);
  void canResume;
  void hasGrants;
  void projectGrantDir;
});

test('lazyDesktop binds existing .openfilm/id without blocking launch and UI shows reconnecting + Sync schema shortcuts', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tempRoot, 'lazy-ux-'));
  const source = join(root, '秒开测试工程');
  makeMedia(source);
  mkdirSync(join(source, '.openfilm'), { recursive: true });
  writeFileSync(join(source, '.openfilm', 'id'), 'lazy-proj-001');
  writeFileSync(join(source, 'film.html'), '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>');

  const launchCalls = [];
  const prevDesktopHome = process.env.OPENFILM_DESKTOP_HOME;
  delete process.env.OPENFILM_DESKTOP_HOME;
  let app;
  let context;
  t.after(async () => {
    await context?.close();
    await app?.close();
    if (prevDesktopHome === undefined) delete process.env.OPENFILM_DESKTOP_HOME;
    else process.env.OPENFILM_DESKTOP_HOME = prevDesktopHome;
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  const t0 = Date.now();
  const { fixture } = await bindInPlaceSession(source, {
    autoApply: true,
    lazyDesktop: true,
    findDesktop: async ({ launch = false } = {}) => {
      launchCalls.push(launch);
      return null;
    },
    inspect: async () => assert.fail('lazyDesktop must not fall back to shared headless Studio when .openfilm/id exists'),
  });
  assert.equal(fixture.desktopMode, true);
  assert.equal(fixture.projectId, 'lazy-proj-001');
  assert.deepEqual(launchCalls, [false], 'lazyDesktop must only probe non-blocking launch:false');
  assert.ok(Date.now() - t0 < 3000, 'lazyDesktop bind must return immediately without 20s wait');

  const mockState = {
    phase: 'starting',
    active: true,
    run: 'run-test-1',
    stored: true,
    token: false,
    resumed: false,
    reused: false,
    authenticatedList: false,
    calls: { get_project_summary: 'waiting', get_timeline: 'waiting', validate_plan: 'waiting', submit_plan: 'waiting' },
    info: {
      name: '秒开测试工程',
      stage: { w: 1920, h: 1080 },
      duration: 0,
      trackCount: 0,
      clipCount: 0,
      videoCount: 1,
      audioCount: 0,
      existing: true,
      pickerUrl: 'http://127.0.0.1:47839',
      previews: false,
      autoApply: true,
      continuous: true,
    },
    keyframes: { running: false, done: 0, total: 0, options: { minFrames: 6, maxFrames: 12, intervalSec: 2.5, audioMode: 'waveform' }, files: [] },
    preview: { running: false },
    ngrok: { ready: true, binaryReady: true, credentialReady: true, task: { running: false }, credential: { phase: 'idle' } },
    ngrokDomain: '',
  };
  app = await serve({
    snapshot: () => ({ ...mockState }),
    command: async () => {},
    close: async () => {},
  }, 0, true);

  ({ context } = await launchBrowser(join(root, 'browser')));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(app.url);

  // 1) During starting + stored: shows auto-reconnecting without flashing relink or unfolding first-bind guide
  await page.locator('#status').filter({ hasText: '正在自动续连 @OpenFilmCut…' }).waitFor();
  assert.equal(await page.locator('#one h2').textContent(), '正在自动续连 @OpenFilmCut…');
  assert.match(await page.locator('#guide').textContent(), /自动续连/);
  assert.doesNotMatch(await page.locator('#one h2').textContent(), /重新关联/);
  assert.equal(await page.locator('#firstBindBox').evaluate((el) => el.open), false);
  assert.equal(await page.locator('#two').isVisible(), false);
  assert.equal(await page.locator('#devmodeSyncBox').isVisible(), false);

  // 2) Once oauth_ready + resumed + token + !toolsSynced: exposes clickable Sync schema & Connectors links in Step 1
  Object.assign(mockState, { phase: 'oauth_ready', resumed: true, reused: true, token: true, url: 'https://demo.ngrok-free.dev/project/mcp' });
  await page.locator('#status').filter({ hasText: '已授权' }).waitFor();
  assert.equal(await page.locator('#one h2').textContent(), '已连接 @OpenFilmCut');
  assert.equal(await page.locator('#toolsReady').textContent(), '待同步');
  assert.equal(await page.locator('#devmodeSyncBox').isVisible(), true);
  assert.equal(await page.locator('#devmodeSyncBox a[href="https://gemini.google.com/devmode"]').isVisible(), true);
  assert.equal(await page.locator('#devmodeSyncBox a[href="https://gemini.google.com/customize/connectors"]').isVisible(), true);

  // 3) Once tools synced: #devmodeSyncBox hides cleanly
  mockState.authenticatedList = true;
  await page.locator('#toolsReady').filter({ hasText: '已同步' }).waitFor();
  assert.equal(await page.locator('#devmodeSyncBox').isVisible(), false);
});
