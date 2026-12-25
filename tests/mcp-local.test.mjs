import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataPaths, WORKBENCH_ROOT } from '../src/config.mjs';
import { inspectStudio, openInStudio, studioApi } from '../src/studio.mjs';
import { bindProject } from '../src/mcp-project.mjs';
import { startLocalMcp } from '../src/mcp-local.mjs';
import { startLocalReview } from '../src/mcp-review.mjs';
import { createMcpOAuth, mcpOAuthFromEnv } from '../src/mcp-oauth.mjs';
import { createBridge } from '../plugin/web-ai-bridge/core/bridge.mjs';
import { makeMedia, runLauncher } from './helpers.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
mkdirSync(temp, { recursive: true });

test('loopback MCP against a real isolated OpenFilm project', async (t) => {
  const data = mkdtempSync(join(temp, 'mcp-'));
  const paths = dataPaths(data);
  const folder = join(paths.library, 'Synthetic MCP');
  const other = join(paths.library, 'Other Synthetic');
  makeMedia(folder);
  mkdirSync(other, { recursive: true });
  runLauncher(['start', '--no-open'], { data });
  t.after(() => runLauncher(['stop'], { data }));
  const { run } = await inspectStudio(paths);
  const { project } = await openInStudio(run, { path: folder, now: false });
  const { project: otherProject } = await openInStudio(run, { path: other, now: false });
  const id = project.id;
  const edit = '/api/plugins/film/projects/' + id + '/edit';
  const first = await studioApi(run, edit, { body: { ops: [{ op: 'insert', newTrack: 0,
    clip: { id: 'already', src: 'assets/clip-a.mp4', at: 0, time: [0, 1],
      attrs: { 'data-name': 'C:\\MCP-LOCAL-ONLY\\clip-a.mp4' } } }] } });
  const path = join(folder, 'film.html');
  const before = readFileSync(path);
  const read = await bindProject(folder, paths);
  let readError = '';
  const { server, url } = await startLocalMcp(options => {
    if (readError) throw Error(readError);
    return read(options);
  });
  t.after(() => server.close());
  await assert.rejects(bindProject(join(data, 'outside'), paths), /ENOENT|工程/);
  const alias = join(paths.library, 'Junction');
  symlinkSync(folder, alias, 'junction');
  await assert.rejects(bindProject(alias, paths), /目录联接/);
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-11-25' };
  const request = (body, input = {}) => fetch(input.url ?? url, { method: 'POST', headers: { ...headers, ...input.headers }, body });
  const rootReply = await fetch(new URL('/', url));
  assert.equal(rootReply.status, 404);
  assert.match(await rootReply.text(), /Use \/project\/mcp/);
  const client = (address) => async (method, params) => {
    const response = await request(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), { url: address });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json\b/);
    const message = await response.json();
    assert.equal(message.jsonrpc, '2.0');
    assert.equal(message.id, 1);
    return message;
  };
  const rpc = client(url);
  const call = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result;
  const validate = (plan) => call('validate_plan', { plan: JSON.stringify(plan) });
  assert.equal(server.address().address, '127.0.0.1');
  assert.equal((await rpc('initialize', { protocolVersion: '2025-11-25' })).result.protocolVersion, '2025-11-25');
  const upperContentType = await request('{"jsonrpc":"2.0","id":2,"method":"ping"}', { headers: { 'content-type': 'Application/JSON; charset=utf-8' } });
  assert.equal(upperContentType.status, 200);
  assert.equal((await request('{"jsonrpc":"2.0","method":"notifications/initialized"}')).status, 202);
  assert.equal((await fetch(url, { headers: { accept: 'text/event-stream' } })).status, 405);
  assert.equal((await request('{}', { headers: { 'mcp-protocol-version': '1900-01-01' } })).status, 400);
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((tool) => tool.name), ['get_project_summary', 'get_timeline', 'validate_plan', 'get_visual_preview']);
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
  assert.equal((await rpc('tools/call', { name: 'apply_plan' })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'undo_plan' })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'submit_plan' })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'get_timeline', arguments: { project: otherProject.id } })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'get_visual_preview', arguments: { mode: 'invalid' } })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'get_visual_preview', arguments: { frames: 99 } })).error.code, -32602);
  assert.equal((await rpc('tools/call', { name: 'get_visual_preview', arguments: { extra: 1 } })).error.code, -32602);
  assert.equal((await request('{}', { headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await request('{}', { url: new URL('/mcp/wrong', url) })).status, 404);
  assert.equal((await request('x'.repeat(1_100_000))).status, 413);
  const assertPrivate = (result) => assert.doesNotMatch(JSON.stringify(result),
    /[a-z]:[\\/]|\\\\|MCP-LOCAL-ONLY|x-studio-key|127\.0\.0\.1/i);
  const { structuredContent: summary } = await call('get_project_summary');
  assert.equal(summary.project, id);
  assert.equal(summary.rev, first.rev);
  assert.equal(summary.clipCount, 1);
  assert.equal(summary.tracks[0].clips[0].id, 'already');
  assert.ok(summary.opExamples.some(op => op.op === 'props' && op.edits[0].prop === 'volume'));
  assert.equal(summary.assets.length, 4);
  const assetsByPath = new Map(summary.assets.map((asset) => [asset.path, asset]));
  assert.equal(assetsByPath.get('assets/clip-a.mp4').dur, 5);
  assert.equal(assetsByPath.get('assets/clip-b.mp4').dur, 6);
  assert.ok(Math.abs(assetsByPath.get('assets/music.mp3').dur - 20) < 0.1);
  assert.equal(Object.hasOwn(assetsByPath.get('assets/title.png'), 'dur'), false);
  assertPrivate(summary);
  const { structuredContent: timeline } = await call('get_timeline');
  assert.equal(timeline.tracks[0].clips[0].id, 'already');
  assertPrivate(timeline);
  assert.equal(Object.hasOwn(timeline.tracks[0].clips[0], 'name'), false);
  const plan = { openfilm_plan: 1, project: id, rev: timeline.rev,
    ops: [{ op: 'insert', clip: { id: 'proposed', src: 'assets/clip-b.mp4', time: [0, 1] }, at: 1, track: 0 }] };
  const result = (await validate(plan)).structuredContent;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.stats.inserted, ['proposed']);
  const overlap = await validate({...plan, ops:[{...plan.ops[0], at:0.75}]});
  assert.match(overlap.structuredContent.errors[0], /already 与 proposed 重叠 0.25s.*at 从 0.75 改为 1/);
  assertPrivate(overlap);
  const misplaced = await validate({...plan, ops:[{...plan.ops[0],clip:{...plan.ops[0].clip,track:0}}]});
  assert.match(misplaced.structuredContent.errors[0], /第 1 项 insert.*clip 外/);
  const unknown = await validate({...plan, ops:[{...plan.ops[0],clip:{src:'C:\\MCP-LOCAL-ONLY\\other.mp4'}}]});
  assert.match(unknown.structuredContent.errors[0], /clip.src.*assets/);
  assertPrivate(unknown);
  const withOutPoint = (end) => ({
    ...plan, ops: [{ ...plan.ops[0], clip: { ...plan.ops[0].clip, time: [0, end] } }],
  });
  const fullClip = await validate(withOutPoint(6));
  assert.equal(fullClip.structuredContent.ok, true, JSON.stringify(fullClip.structuredContent));
  assert.deepEqual(fullClip.structuredContent.stats.inserted, ['proposed']);
  const tooLong = await validate(withOutPoint(9));
  assert.equal(tooLong.isError, true);
  assert.equal(tooLong.structuredContent.ok, false);
  assert.deepEqual(tooLong.structuredContent.errors, ['片段 proposed 的出点为 9s，素材时长为 6s。time[1] 请勿超过 6s。']);
  assertPrivate(tooLong);
  const atEnd = await validate({ ...plan, ops: [{ ...plan.ops[0], clip: { ...plan.ops[0].clip, time: [6, 6.5] } }] });
  assert.equal(atEnd.isError, true);
  assert.ok(atEnd.structuredContent.errors.some(message => message.includes('time[0] 必须小于 6s')));
  assertPrivate(atEnd);
  assert.equal((await validate({ ...plan, openfilm_plan: 2 })).isError, true);
  assert.equal((await validate({ ...plan, project: otherProject.id })).isError, true);
  assert.equal((await validate({ ...plan, ops: [{ ...plan.ops[0], clip: { src: 'assets/missing.mp4', time: [0, 1] } }] })).isError, true);
  const invalid = await call('validate_plan', { plan: '  {"openfilm_plan":1, "broken": C:\\MCP-LOCAL-ONLY}' });
  assert.equal(invalid.isError, true);
  assertPrivate(invalid);
  assert.deepEqual(readFileSync(path), before, 'reads and every validation leave film bytes alone');

  await t.test('OAuth requires a live audience-bound tester grant and exposes only three read tools', async (t) => {
    const config = {
      resource: 'https://openfilm.example.test/mcp', issuer: 'https://auth.example.test',
      introspection: 'https://auth.example.test/introspect', clientId: 'synthetic-gemini-client',
      subject: 'synthetic-tester', introspectionId: 'openfilm-introspection', introspectionSecret: randomBytes(24).toString('hex'),
    };
    const token = randomBytes(24).toString('hex');
    const good = { active: true, iss: config.issuer, aud: [config.resource], client_id: config.clientId, sub: config.subject,
      scope: 'openfilm:synthetic:read', exp: Math.floor(Date.now() / 1000) + 60, token_type: 'Bearer' };
    let claims = good;
    let issuerAvailable = true;
    let flow = 'code';
    const mockIssuer = async (url, request) => {
      if (String(url).endsWith('/.well-known/oauth-authorization-server')) {
        return Response.json({ issuer: config.issuer, introspection_endpoint: config.introspection,
          authorization_endpoint: config.issuer + '/authorize', token_endpoint: config.issuer + '/token',
          response_types_supported: [flow], code_challenge_methods_supported: ['S256'] });
      }
      assert.equal(String(url), config.introspection);
      assert.equal(request.redirect, 'error');
      assert.equal(request.method, 'POST');
      assert.equal(request.body.get('token_type_hint'), 'access_token');
      assert.match(request.headers.authorization, /^Basic /);
      if (!issuerAvailable) return new Response(null, { status: 503 });
      return Response.json(request.body.get('token') === token ? claims : { active: false });
    };
    assert.throws(() => mcpOAuthFromEnv({}), /未启动/);
    assert.throws(() => createMcpOAuth({ ...config, resource: 'http://openfilm.example.test/mcp' }), /HTTPS/);
    const oauth = createMcpOAuth(config, mockIssuer);
    flow = 'token';
    await assert.rejects(startLocalMcp(read, { oauth }), /未能核验/);
    flow = 'code';
    issuerAvailable = false;
    await assert.rejects(startLocalMcp(read, { oauth }), /未能核验/);
    issuerAvailable = true;
    await assert.rejects(startLocalMcp(read, { oauth, submitPlan: () => {} }), /只读/);
    const events = [];
    let reads = 0;
    const secured = await startLocalMcp(() => { reads++; return read(); }, { oauth, record: (event) => events.push(event) });
    t.after(() => secured.server.close());
    assert.equal(secured.server.address().address, '127.0.0.1');
    const send = (method, params, grant) => request(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), {
      url: secured.url, headers: grant ? { authorization: 'Bearer ' + grant } : {},
    });
    const anonymous = await send('tools/list');
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
    const metadata = await (await fetch(new URL('/.well-known/oauth-protected-resource/mcp', secured.url))).json();
    assert.equal(metadata.resource, config.resource);
    assert.deepEqual(metadata.authorization_servers, [config.issuer]);
    assert.equal((await fetch(new URL('/review', secured.url))).status, 404);
    assert.equal((await fetch(new URL('/api/health', secured.url))).status, 404);
    assert.equal((await send('tools/list', {}, 'unissued')).status, 401);
    for (const changed of [
      { active: false }, { iss: 'https://other.example.test' }, { aud: 'https://other.example.test/mcp' },
      { client_id: 'another-client' }, { sub: 'another-user' }, { exp: 1 }, { token_type: 'refresh_token' },
    ]) {
      claims = { ...good, ...changed };
      assert.equal((await send('tools/call', { name: 'get_timeline' }, token)).status, 401);
    }
    claims = { ...good, scope: 'openid' };
    assert.equal((await send('tools/call', { name: 'get_timeline' }, token)).status, 403);
    issuerAvailable = false;
    assert.equal((await send('tools/call', { name: 'get_timeline' }, token)).status, 503);
    assert.equal(reads, 0);
    issuerAvailable = true;
    claims = good;
    assert.equal((await (await send('initialize', { protocolVersion: '2025-11-25' }, token)).json()).result.protocolVersion, '2025-11-25');
    const allowed = (await (await send('tools/list', {}, token)).json()).result.tools.map((tool) => tool.name);
    assert.deepEqual(allowed, ['get_project_summary', 'get_timeline', 'validate_plan', 'get_visual_preview']);
    for (const name of ['submit_plan', 'approve_plan', 'apply_plan', 'undo_plan']) {
      const response = await send('tools/call', { name }, token);
      assert.equal((await response.json()).error.code, -32602);
    }
    for (const name of allowed) {
      const args = name === 'validate_plan' ? { plan: JSON.stringify(plan) } : name === 'get_visual_preview' ? { mode: 'assets' } : {};
      const response = await send('tools/call', { name, arguments: args }, token);
      const result = (await response.json()).result;
      if (name === 'get_visual_preview') { assert.equal(result.structuredContent, undefined); assert.equal(JSON.parse(result.content[0].text).ok, true); assert.equal(result.content[1].type, 'image'); } else assert.equal(result.structuredContent.project, id);
      assert.equal(Boolean(result.isError), false);
      assertPrivate(result);
    }
    assert.equal(reads, 4);
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(events.map(({ method, tool }) => tool ?? method), ['initialize', 'tools/list', ...allowed]);
    assert.ok(events.every((event) => Object.keys(event).every((key) => ['at', 'outcome', 'method', 'tool'].includes(key))));
    claims = { active: false };
    assert.equal((await send('tools/call', { name: 'get_timeline' }, token)).status, 401);
    assert.equal(reads, 4);
    const expiring = await startLocalMcp(read, { oauth, ttlMs: 50 });
    await once(expiring.server, 'close');
    assert.equal(expiring.server.listening, false);
    await assert.rejects(fetch(expiring.url));
  });

  const review = await startLocalReview(read);
  t.after(() => review.server.close());
  const withReview = await startLocalMcp(read, { submitPlan: review.submit });
  t.after(() => withReview.server.close());
  const reviewRpc = client(withReview.url);
  const submit = async (proposed) => (await reviewRpc('tools/call', {
    name: 'submit_plan', arguments: { plan: JSON.stringify(proposed) },
  })).result.structuredContent;
  assert.equal(review.server.address().address, '127.0.0.1');
  assert.notEqual(review.server.address().port, withReview.server.address().port);
  const { tools: reviewTools } = (await reviewRpc('tools/list')).result;
  assert.deepEqual(reviewTools.map((tool) => tool.name), [...tools.map((tool) => tool.name), 'submit_plan']);
  assert.equal((await reviewRpc('tools/call', { name: 'approve_plan', arguments: {} })).error.code, -32602);
  assert.equal((await fetch(new URL(new URL(review.url).pathname, withReview.url))).status, 404);
  assert.equal((await submit({ ...plan, project: otherProject.id })).ok, false);
  const submitted = await submit(plan);
  assertPrivate(submitted);
  assert.equal(submitted.status, 'pending_local_review');
  assert.equal((await submit({ ...plan, summary: 'same operations' })).fingerprint, submitted.fingerprint);
  assert.equal((await submit({ ...plan, ops: [{ op: 'stage', w: 1080, h: 1920 }] })).ok, false);
  const reviewPage = async () => (await fetch(review.url)).text();
  const ticketIn = (html) => html.match(/name="ticket" value="([a-f0-9]+)"/)?.[1];
  const localAction = (ticket, { action = 'approve', origin = new URL(review.url).origin } = {}) => fetch(review.url, {
    method: 'POST', headers: { origin }, body: new URLSearchParams({ action, ticket }),
  });
  const page = await reviewPage();
  const ticket = ticketIn(page);
  assert.ok(ticket);
  assert.match(page, /新增 1 段/);
  assert.match(page, /查看操作明细/);
  assert.equal((await localAction(ticket, { origin: 'https://example.test' })).status, 403);
  assert.deepEqual(readFileSync(path), before, 'pending review does not write');
  const approval = await localAction(ticket);
  assert.equal(approval.status, 200);
  const html = await approval.text();
  const approvedJson = html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/)?.[1].replaceAll('&quot;', '"');
  assert.deepEqual(JSON.parse(approvedJson), plan);
  assert.equal((await localAction(ticket)).status, 409);
  assert.equal((await submit(plan)).status, 'already_prepared');
  assert.deepEqual(readFileSync(path), before, 'approval prepares a clipboard handoff without editing');

  // Exercise the existing clipboard bridge against the real native edit and undo routes.
  const initialProject = await read();
  const bridge = createBridge({
    filmOf: () => ({
      read: async () => {
        const { input } = await read();
        return { value: input.film, rev: input.rev, missing: !input.film };
      },
      write: (ops, base) => studioApi(run, edit, { body: { base, ops } }),
    }),
    filesOf: () => initialProject.input.files, applyOps: initialProject.applyOps,
  });
  const clipPlan = await bridge.prepare(id, approvedJson);
  assert.equal(clipPlan.result.ok, true);
  const written = await bridge.apply(id, clipPlan);
  assert.deepEqual(written.stats.inserted, ['proposed']);
  assert.notDeepEqual(readFileSync(path), before);
  const undone = await bridge.undo(id, { expectedRev: written.rev, expectedLast: bridge.last(id) });
  assert.equal(undone.restoredTo, first.rev);
  const restored = await call('get_timeline');
  assert.deepEqual(restored.structuredContent.tracks, timeline.tracks);

  const newBase = restored.structuredContent.rev;
  const waiting = { ...plan, rev: newBase, ops: [{ op: 'stage', w: 1080, h: 1920 }] };
  assert.equal((await submit(waiting)).status, 'pending_local_review');
  const staleTicket = ticketIn(await reviewPage());
  assert.ok(staleTicket);
  const updated = await studioApi(run, edit, { body: { base: newBase, ops: [{ op: 'props', edits: [{ clip: 'already', prop: 'volume', value: 0.5 }] }] } });
  assert.notEqual(updated.rev, newBase);
  const afterManual = readFileSync(path);
  assert.equal((await localAction(staleTicket)).status, 409);
  assert.deepEqual(readFileSync(path), afterManual, 'stale local approval leaves intervening edit alone');
  assert.equal((await validate(plan)).isError, true);
  assert.equal((await submit(waiting)).ok, false);
  const fresh = (await call('get_timeline')).structuredContent;
  assert.equal(fresh.rev, updated.rev);
  assertPrivate(fresh);
  assert.equal((await call('get_project_summary')).structuredContent.rev, updated.rev);

  // The native endpoint itself rebases an older edit when only unrelated fields changed.
  const rebased = await studioApi(run, edit, { body: { base: newBase, ops: waiting.ops } });
  assert.equal(rebased.rebased, true);
  assert.notEqual(rebased.rev, updated.rev);
  assert.equal(rebased.value.tracks[0].clips[0].volume, 0.5);
  await t.test('a replaced source invalidates its cached duration and bad media stays unknown', async () => {
    const clipB = join(folder, 'assets', 'clip-b.mp4');
    const saved = readFileSync(clipB);
    const latest = async () => (await call('get_project_summary')).structuredContent.assets
      .find(asset => asset.path === 'assets/clip-b.mp4');
    const filmBefore = readFileSync(path);
    try {
      writeFileSync(clipB, 'not a video');
      assert.equal(Object.hasOwn(await latest(), 'dur'), false);
      writeFileSync(clipB, readFileSync(join(folder, 'assets', 'clip-a.mp4')));
      assert.equal((await latest()).dur, 5);
    } finally {
      writeFileSync(clipB, saved);
    }
    assert.equal((await latest()).dur, 6);
    assert.deepEqual(readFileSync(path), filmBefore);
  });
  await t.test('copy integrity errors give Gemini a fixed resync message without disk paths', async () => {
    const localPath = 'C:\\Private\\extra.mp4';
    try {
      for (const prefix of ['副本包含未选中的额外文件', '副本内容发生变化', '副本文件类型发生变化', '副本素材清单发生变化', '未知错误']) {
        readError = prefix + localPath;
        const result = await call('get_project_summary');
        assert.equal(result.isError, true);
        assert.equal(result.content[0].text, prefix === '未知错误'
          ? '无法读取绑定工程。请确认隔离 Studio 与工程身份、项目文件格式及本地素材后重新绑定。'
          : '当前工程副本检测到未登记的本地文件变动。请在本机工作台点击「切换工程」重新打开一次该工程以同步完整文件清单。');
      }
    } finally {
      readError = '';
    }
  });
  const identity = join(folder, '.openfilm', 'id');
  writeFileSync(identity, 'different-binding');
  assert.equal((await call('get_project_summary')).isError, true);
  writeFileSync(identity, id);
  runLauncher(['stop'], { data });
  assert.equal((await call('get_timeline')).isError, true);
});
