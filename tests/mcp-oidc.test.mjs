import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { dataPaths, WORKBENCH_ROOT } from '../src/config.mjs';
import { activateLocalOidc, AUTH_FAILURES, diagnoseProjectRedirectHint, geminiRedirect, MAX_REGISTRATION_BYTES, MAX_REGISTRATION_REDIRECTS, parseDynamicRegistration, readRegistrationRequest, REGISTER_REASONS, startLocalOidcGate } from '../src/mcp-oidc.mjs';
import { bindOidcProject } from '../src/mcp-oidc-binding.mjs';
import { mcpReadScope, mcpReviewScope } from '../src/mcp-oauth.mjs';
import { approvalFeedback, createOperatorConsole } from '../src/mcp-oidc-console.mjs';
import { bindProject } from '../src/mcp-project.mjs';
import { startLocalReview } from '../src/mcp-review.mjs';
import { inspectStudio, openInStudio, studioApi } from '../src/studio.mjs';
import { makeMedia, runLauncher } from './helpers.mjs';

test('real oidc-provider authorization code, operator decision, PKCE and revocation on loopback', async (t) => {
  const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(temp, { recursive: true });
  const data = mkdtempSync(join(temp, 'oidc-project-'));
  const paths = dataPaths(data);
  const folder = join(paths.library, 'Synthetic OAuth');
  makeMedia(folder);
  runLauncher(['start', '--no-open'], { data });
  t.after(() => runLauncher(['stop'], { data }));
  const { run } = await inspectStudio(paths);
  const { project } = await openInStudio(run, { path: folder, now: false });
  const selected = await bindOidcProject({ project: folder, paths });
  assert.equal((await selected()).input.projectId, project.id, 'explicit --project uses the normal workbench binding');
  const synthetic = await bindOidcProject({ fixture: { folder } });
  assert.equal((await synthetic()).input.projectId, project.id, '--fixture keeps the synthetic binding');
  const first = await studioApi(run, '/api/plugins/film/projects/' + project.id + '/edit', {
    body: { ops: [{ op: 'insert', newTrack: 0, clip: { id: 'initial', src: 'assets/clip-a.mp4', time: [0, 1] } }] },
  });
  const film = join(folder, 'film.html');
  const before = readFileSync(film);
  let gate = await startLocalOidcGate();
  t.after(() => gate.close());
  assert.equal((await fetch(gate.url + '/mcp')).status, 503);
  const notices = [];
  const events = [];
  const traces = [];
  const canonical = 'https://workbench.example.test';
  const redirectUri = 'https://oauth-redirect-test.googleusercontent.com/r/openfilm-test';
  const localApprovalUrl = 'http://127.0.0.1:4797';
  const fixture = { gate, readProject: await bindProject(folder, paths), origin: canonical, redirectUri, localApprovalUrl,
    notify: (notice) => notices.push(notice), record: (event) => events.push(event), trace: (event) => traces.push(event) };
  let active = await activateLocalOidc(fixture);
  t.after(() => active.close());
  const jar = new Map();
  const local = async (input, options = {}) => {
    const { jar: cookies = jar, ...init } = options;
    const url = new URL(input, canonical);
    assert.equal(url.origin, canonical, 'requests never leave the local fixture');
    const response = await fetch(gate.url + url.pathname + url.search, {
      ...init, redirect: 'manual', headers: {
        cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; '), ...init.headers,
      },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const [name, value] = pair.split('=');
      if (value) cookies.set(name, value); else cookies.delete(name);
    }
    return response;
  };
  const rpc = (method, params, token) => local('/mcp', {
    method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json',
      ...(token && { authorization: 'Bearer ' + token }) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const post = (url, params) => local(url, { method: 'POST', body: new URLSearchParams(params) });
  const meta = (await (await local('/.well-known/oauth-authorization-server')).json());
  assert.equal(meta.issuer, canonical);
  assert.deepEqual(meta.scopes_supported, [mcpReadScope]);
  assert.deepEqual(meta.grant_types_supported, ['authorization_code', 'refresh_token']);
  assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none']);
  assert.ok(meta.code_challenge_methods_supported.includes('S256'));
  assert.ok(meta.response_types_supported.includes('code'));
  assert.equal(Object.hasOwn(meta, 'introspection_endpoint'), false);
  assert.equal(Object.hasOwn(meta, 'registration_endpoint'), false);
  assert.equal((await post('/token/introspection', {})).status, 404);
  assert.equal((await local('/api/health')).status, 404);
  assert.equal((await local('/review')).status, 404);
  assert.equal((await local('/Projects/film.html')).status, 404);
  const init = await rpc('initialize', { protocolVersion: '2025-11-25' });
  assert.equal(init.status, 200);
  const catalog = await (await rpc('tools/list')).json();
  assert.deepEqual(catalog.result.tools.map(t => t.name), ['get_project_summary','get_timeline','validate_plan','get_visual_preview']);
  assert.ok(!JSON.stringify(catalog).includes(project.id));
  assert.ok(!JSON.stringify(catalog).includes('clip-a.mp4'));
  for (const {name} of catalog.result.tools) {
    const denied = await rpc('tools/call', { name, arguments: {} });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('www-authenticate'), /oauth-protected-resource/);
  }
  assert.equal((await rpc('tools/list', {}, 'expired')).status, 401);
  assert.equal((await rpc('resources/read')).status, 401);
  assert.equal(events.filter(e => e.outcome === 'catalog_only').length, 2);
  events.length = 0;
  const resource = await (await local('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(resource.resource, active.mcpUrl);
  assert.throws(() => geminiRedirect('https://oauth-redirect-test.googleusercontent.com/r/openfilm-test?x=other'));

  async function obtainCode({ letExpire = false, useDefault = false, scope = mcpReadScope } = {}) {
    jar.clear();
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(18).toString('base64url');
    const query = new URLSearchParams({
      client_id: active.clientId, response_type: 'code', redirect_uri: redirectUri,
      scope, resource: active.mcpUrl, state, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    if (useDefault) {
      query.delete('scope');
      query.delete('resource');
    }
    const unsupported = new URLSearchParams(query);
    unsupported.set('scope', scope === mcpReadScope ? mcpReviewScope : mcpReadScope);
    assert.equal((await local('/auth?' + unsupported)).status, 400);
    unsupported.set('scope', scope);
    unsupported.set('resource', 'https://other.example.test/mcp');
    assert.equal((await local('/auth?' + unsupported)).status, 400);
    const otherRedirect = new URLSearchParams(query);
    otherRedirect.set('redirect_uri', redirectUri + '-other');
    assert.equal((await local('/auth?' + otherRedirect)).status, 400);
    const withoutPkce = new URLSearchParams(query);
    withoutPkce.delete('code_challenge_method');
    assert.equal((await local('/auth?' + withoutPkce)).status, 400);
    let response = await local('/auth?' + query);
    for (let i = 0; i < 6; i++) {
      const next = new URL(response.headers.get('location'), canonical);
      if (next.origin !== canonical) {
        assert.equal(next.origin + next.pathname, redirectUri);
        assert.equal(next.searchParams.get('state'), state);
        const code = next.searchParams.get('code');
        assert.ok(code, next.searchParams.get('error') ?? 'missing authorization code');
        return { code, verifier };
      }
      response = await local(next);
      if (next.pathname.startsWith('/interaction/')) {
        assert.equal(response.status, 200);
        const waiting = await response.text();
        assert.match(waiting, /正在等待/);
        assert.doesNotMatch(waiting, /http-equiv="refresh"/i);
        const csp = response.headers.get('content-security-policy');
        assert.match(csp, /default-src 'none'/);
        assert.match(csp, /connect-src 'self'/);
        const nonce = csp.match(/script-src 'nonce-([A-Za-z0-9_-]+)'/)?.[1];
        assert.ok(nonce, 'waiting page uses a nonce script policy');
        assert.ok(waiting.includes(`<script nonce="${nonce}">`));
        assert.match(waiting, /\/status/);
        assert.match(waiting, /location\.reload/);
        const notice = notices.at(-1);
        assert.ok(waiting.includes(notice.receipt));
        assert.equal(notice.redirectUri, redirectUri);
        assert.equal(notice.scope, scope);
        const parallel = await Promise.all([local(next), local(next)]);
        for (const same of parallel) assert.ok((await same.text()).includes(notice.receipt));
        assert.equal(notices.at(-1), notice);
        assert.equal((await local(next, { method: 'POST' })).status, 404);
        const noCookie = await local(next, { headers: { cookie: '' } });
        assert.equal(noCookie.status, 403);
        assert.match(await noCookie.text(), /重新发起连接/);
        const statusUrl = next.pathname + '/status';
        const statusResponse = await local(statusUrl);
        assert.equal(statusResponse.status, 200);
        assert.equal(statusResponse.headers.get('cache-control'), 'no-store');
        assert.equal(statusResponse.headers.get('content-type'), 'application/json; charset=utf-8');
        const statusText = await statusResponse.text();
        assert.equal(statusText.includes(notice.receipt), false);
        assert.deepEqual(JSON.parse(statusText), { state: 'pending' });
        assert.equal((await local(statusUrl, { method: 'POST' })).status, 404);
        assert.equal((await local(statusUrl, { headers: { origin: 'https://external.example.test' } })).status, 403);
        assert.equal((await local(statusUrl, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
        assert.equal(active.approve('0000000000000000'), 'unknown');
        if (letExpire) {
          t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 121_000 });
          try {
            assert.equal(active.approve(notice.receipt), 'expired');
            assert.deepEqual(await (await local(statusUrl)).json(), { state: 'expired' });
            const expired = await local(next);
            assert.equal(expired.status, 410);
            assert.match(await expired.text(), /重新发起连接/);
            assert.equal(notices.at(-1), notice);
          } finally {
            t.mock.timers.reset();
          }
          return;
        }
        // The fixture simulates the local terminal operator. HTTP cannot call approve().
        assert.equal(active.approve(notice.receipt), 'approved');
        assert.equal(active.approve(notice.receipt), 'duplicate');
        assert.deepEqual(await (await local(statusUrl)).json(), { state: 'approved' });
        response = await local(next);
        assert.equal(response.status, 303);
        assert.deepEqual(await (await local(statusUrl)).json(), { state: 'submitted' });
        const noticesBeforeRetry = notices.length;
        const retry = await local(next);
        assert.equal(notices.length, noticesBeforeRetry, 'reloading an already submitted interaction must not produce another approval number');
        assert.equal(retry.status, 409);
        assert.match(await retry.text(), /已提交/);
        assert.equal(active.approve(notice.receipt), 'duplicate');
      }
    }
    assert.fail('OAuth did not reach its registered callback');
  }

  const exchange = ({ code, verifier }) => post(meta.token_endpoint, {
    grant_type: 'authorization_code', client_id: active.clientId, code, code_verifier: verifier,
    redirect_uri: redirectUri, resource: active.mcpUrl,
  });
  async function openPendingInteraction(cookies) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(18).toString('base64url');
    const query = new URLSearchParams({
      client_id: active.clientId, response_type: 'code', redirect_uri: redirectUri,
      scope: mcpReadScope, resource: active.mcpUrl, state, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    let response = await local('/auth?' + query, { jar: cookies });
    for (let i = 0; i < 6; i++) {
      const next = new URL(response.headers.get('location'), canonical);
      assert.equal(next.origin, canonical);
      response = await local(next, { jar: cookies });
      if (next.pathname.startsWith('/interaction/')) {
        assert.equal(response.status, 200);
        const waiting = await response.text();
        const receipt = waiting.match(/#approve=([a-f0-9]{16})/)?.[1];
        assert.ok(receipt);
        const link = waiting.match(/href="([^"]+)" target="_blank"/)?.[1];
        assert.equal(link, localApprovalUrl + '/#approve=' + receipt);
        return { next, verifier, receipt, state, link };
      }
    }
    assert.fail('no pending interaction');
  }
  // Concurrent requests must be distinguished by their displayed receipt.
  assert.deepEqual(await (await local('/interaction/missing/status')).json(), { state: 'missing' });
  const firstJar = new Map();
  const secondJar = new Map();
  const firstPending = await openPendingInteraction(firstJar);
  const secondPending = await openPendingInteraction(secondJar);
  assert.notEqual(firstPending.next.pathname, secondPending.next.pathname);
  assert.equal(active.approvePending(), 'ambiguous');
  const firstStatus = firstPending.next.pathname + '/status';
  const secondStatus = secondPending.next.pathname + '/status';
  assert.deepEqual(await (await local(firstStatus, { jar: firstJar })).json(), { state: 'pending' });
  assert.deepEqual(await (await local(secondStatus, { jar: secondJar })).json(), { state: 'pending' });
  assert.equal(active.approve(new URL(secondPending.link).hash.slice('#approve='.length)), 'approved');
  assert.deepEqual(await (await local(firstStatus, { jar: firstJar })).json(), { state: 'pending' });
  assert.deepEqual(await (await local(secondStatus, { jar: secondJar })).json(), { state: 'approved' });
  const secondReload = await local(secondPending.next, { jar: secondJar });
  assert.equal(secondReload.status, 303);
  assert.deepEqual(await (await local(secondStatus, { jar: secondJar })).json(), { state: 'submitted' });
  assert.equal((await local(secondPending.next, { jar: secondJar })).status, 409);
  let secondCode = new URL(secondReload.headers.get('location'), canonical);
  for (let i = 0; i < 4 && secondCode.origin === canonical; i++) {
    const hop = await local(secondCode, { jar: secondJar });
    assert.equal(hop.status, 303);
    secondCode = new URL(hop.headers.get('location'), canonical);
  }
  assert.equal(secondCode.origin + secondCode.pathname, redirectUri);
  assert.equal(secondCode.searchParams.get('state'), secondPending.state);
  assert.equal(active.approve(firstPending.receipt), 'approved');
  assert.equal(active.approve(firstPending.receipt), 'duplicate');
  const firstReload = await local(firstPending.next, { jar: firstJar });
  assert.equal(firstReload.status, 303);
  assert.deepEqual(await (await local(firstStatus, { jar: firstJar })).json(), { state: 'submitted' });
  assert.equal(active.approve(secondPending.receipt), 'duplicate');
  assert.equal(active.approve(firstPending.receipt), 'duplicate');
  const secondIssued = await exchange({ code: secondCode.searchParams.get('code'), verifier: secondPending.verifier });
  assert.equal(secondIssued.status, 200);
  assert.ok((await secondIssued.json()).access_token);
  await obtainCode({ letExpire: true });
  const wrong = await obtainCode();
  assert.equal((await exchange({ ...wrong, verifier: randomBytes(32).toString('base64url') })).status, 400);
  const valid = await obtainCode();
  const issued = await exchange(valid);
  assert.equal(issued.status, 200, issued.ok ? '' : await issued.clone().text());
  const token = (await issued.json()).access_token;
  assert.ok(token);
  const initialize = await rpc('initialize', { protocolVersion: '2025-11-25' }, token);
  assert.equal(initialize.status, 200);
  const tools = (await (await rpc('tools/list', {}, token)).json()).result.tools.map(({ name }) => name);
  assert.deepEqual(tools, ['get_project_summary', 'get_timeline', 'validate_plan', 'get_visual_preview']);
  const plan = JSON.stringify({ openfilm_plan: 1, project: project.id, rev: first.rev,
    ops: [{ op: 'insert', clip: { id: 'next', src: 'assets/clip-b.mp4', time: [0, 1] }, at: 1, track: 0 }] });
  for (const name of tools) {
    const result = (await (await rpc('tools/call', { name, arguments: name === 'validate_plan' ? { plan } : name === 'get_visual_preview' ? { mode: 'assets' } : {} }, token)).json()).result;
    assert.equal(Boolean(result.isError), false);
    if (name === 'get_visual_preview') { assert.equal(result.structuredContent, undefined); assert.equal(JSON.parse(result.content[0].text).ok, true); } else assert.equal(result.structuredContent.project, project.id);
    assert.doesNotMatch(JSON.stringify(result), /[a-z]:\\|127\.0\.0\.1/i);
  }
  assert.equal((await (await rpc('tools/call', { name: 'submit_plan' }, token)).json()).error.code, -32602);
  assert.deepEqual(readFileSync(film), before);
  assert.deepEqual(events.map(({ method, tool }) => tool ?? method), ['initialize', 'tools/list', ...tools]);
  const revoked = await post(meta.revocation_endpoint, { token, client_id: active.clientId, token_type_hint: 'access_token' });
  assert.equal(revoked.status, 200);
  assert.equal((await rpc('tools/list', {}, token)).status, 401);
  assert.equal((await exchange(valid)).status, 400);
  const nextToken = (await (await exchange(await obtainCode())).json()).access_token;
  assert.ok(nextToken);
  await active.revoke();
  assert.equal((await rpc('tools/list', {}, nextToken)).status, 401);
  const implicit = await obtainCode({ useDefault: true });
  const issuedDefault = await post(meta.token_endpoint, { grant_type: 'authorization_code', client_id: active.clientId,
    code: implicit.code, code_verifier: implicit.verifier, redirect_uri: redirectUri });
  const body = await issuedDefault.json();
  assert.equal(body.scope, mcpReadScope);
  assert.ok(body.refresh_token);
  assert.ok(body.expires_in > 7100 && body.expires_in <= 7200);
  const listed = await rpc('tools/list', {}, body.access_token);
  assert.deepEqual((await listed.json()).result.tools.map(t => t.name), tools);
  const renew = refresh_token => post(meta.token_endpoint, { grant_type: 'refresh_token', client_id: active.clientId, refresh_token });
  const refreshed = await renew(body.refresh_token);
  assert.equal(refreshed.status, 200);
  const fresh = await refreshed.json();
  assert.ok(fresh.refresh_token && fresh.refresh_token !== body.refresh_token);
  assert.equal(fresh.scope, mcpReadScope);
  assert.equal((await rpc('tools/call', {name: 'get_timeline', arguments: {}}, fresh.access_token)).status, 200);
  await active.revoke();
  assert.equal((await renew(fresh.refresh_token)).status, 400);
  assert.equal((await rpc('tools/call', {name: 'get_timeline', arguments: {}}, fresh.access_token)).status, 401);
  assert.ok(traces.some(e => e.stage === 'authorize' && e.scopeKind === 'omitted'));
  assert.ok(traces.some(e => e.stage === 'token' && e.status === 200));
  assert.ok(traces.some(e => e.stage === 'revoke' && e.status === 200));
  assert.ok(traces.some(e => e.stage === 'mcp' && e.status === 200 && e.bearerPresent));
  for (const value of [body.access_token, body.refresh_token, fresh.refresh_token, fresh.access_token, implicit.code, implicit.verifier, redirectUri, notices.at(-1).receipt])
    assert.equal(JSON.stringify(traces).includes(value), false);
  assert.deepEqual(readFileSync(film), before);
  await active.close();
  await assert.rejects(fetch(gate.url));

  const review = await startLocalReview(fixture.readProject);
  t.after(() => review.server.close());
  gate = await startLocalOidcGate();
  let submissions = 0;
  active = await activateLocalOidc({ ...fixture, gate, submitReview(planText) {
    submissions++;
    return review.submit(planText);
  } });
  const reviewMeta = await (await local('/.well-known/oauth-authorization-server')).json();
  const reviewResource = await (await local('/.well-known/oauth-protected-resource/mcp')).json();
  assert.deepEqual(reviewMeta.scopes_supported, [mcpReviewScope]);
  assert.deepEqual(reviewResource.scopes_supported, [mcpReviewScope]);
  const anonymous = await (await rpc('tools/list')).json();
  assert.deepEqual(anonymous.result.tools.map(({ name }) => name), tools);
  const submit = (bearer) => rpc('tools/call', { name: 'submit_plan', arguments: { plan } }, bearer);
  const unauthenticated = await submit();
  assert.equal(unauthenticated.status, 401);
  assert.ok(unauthenticated.headers.get('www-authenticate').includes(mcpReviewScope));
  assert.equal((await submit(token)).status, 401);
  assert.equal(submissions, 0);
  const reviewCode = await obtainCode({ scope: mcpReviewScope, useDefault: true });
  const reviewTokenResponse = await exchange(reviewCode);
  assert.equal(reviewTokenResponse.status, 200);
  const reviewToken = await reviewTokenResponse.json();
  assert.equal(reviewToken.scope, mcpReviewScope);
  const listedReview = await (await rpc('tools/list', {}, reviewToken.access_token)).json();
  assert.deepEqual(listedReview.result.tools.map(({ name }) => name), [...tools, 'submit_plan']);
  const badArguments = await (await rpc('tools/call', { name: 'submit_plan', arguments: { plan: {} } }, reviewToken.access_token)).json();
  assert.equal(badArguments.error.code, -32602);
  assert.equal(submissions, 0);
  const queued = await (await submit(reviewToken.access_token)).json();
  assert.equal(queued.result.structuredContent.status, 'pending_local_review');
  assert.equal(submissions, 1);
  assert.equal((await local('/review')).status, 404);
  assert.equal((await post('/confirm', {})).status, 404);
  const reviewPath = new URL(review.url).pathname;
  assert.equal((await local(reviewPath)).status, 404);
  assert.equal((await post(reviewPath, { action: 'approve' })).status, 404);
  assert.equal((await local('/Projects/film.html')).status, 404);
  await active.revoke();
  assert.equal((await submit(reviewToken.access_token)).status, 401);
  assert.equal(submissions, 1);
  assert.deepEqual(readFileSync(film), before);
  await active.close();

  if (process.platform === 'win32') {
    const { forgetGrants, hasGrants, canResume } = await import('../src/remember-grant.mjs');
    const storeDir = join(data,'remember-test');
    const reopen = async (suffix = '') => {
      await active.close();
      gate = await startLocalOidcGate();
      active = await activateLocalOidc({ ...fixture, gate, redirectUri:redirectUri+suffix,
        submitReview:review.submit, remember:true, ttlMs:Infinity, storeDir });
      assert.equal(active.expiresAt,null);
    };
    const authorize = async () => (await exchange(await obtainCode({scope:mcpReviewScope,useDefault:true}))).json();
    await reopen();
    assert.equal(canResume(storeDir),false);
    const saved = await authorize();
    assert.ok(saved.access_token && saved.refresh_token);
    assert.ok(saved.expires_in > 2 * 60 * 60 && saved.expires_in <= 86400 && saved.expires_in * 1000 < 2 ** 31,
      'remembered project access tokens use a 24-hour window safe against 32-bit ms overflow');
    assert.equal(canResume(storeDir),true);
    await reopen('-other');
    assert.equal((await renew(saved.refresh_token)).status,400);
    assert.equal((await rpc('tools/list',{},saved.access_token)).status,401);
    await reopen();
    assert.equal((await rpc('tools/list',{},saved.access_token)).status,200);
    const rotated = await (await renew(saved.refresh_token)).json();
    assert.ok(rotated.refresh_token && rotated.refresh_token!==saved.refresh_token);
    assert.ok(rotated.expires_in > 2 * 60 * 60 && rotated.expires_in <= 86400 && rotated.expires_in * 1000 < 2 ** 31);
    await reopen();
    const resumed = await (await renew(rotated.refresh_token)).json();
    assert.ok(resumed.access_token && resumed.refresh_token);
    assert.equal((await rpc('tools/call',{name:'get_timeline',arguments:{}},resumed.access_token)).status,200);
    await active.revoke();
    assert.equal(canResume(storeDir),false);
    assert.equal((await renew(resumed.refresh_token)).status,400);
    assert.equal((await rpc('tools/list',{},resumed.access_token)).status,401);
    const old = await authorize();
    t.mock.timers.enable({apis:['Date'],now:Date.now()+25*3600_000});
    try {
      assert.equal(canResume(storeDir),true);
      assert.equal((await rpc('tools/list',{},old.access_token)).status,401);
      const dayTwoResponse = await renew(old.refresh_token);
      assert.equal(dayTwoResponse.status,200);
      const dayTwo = await dayTwoResponse.json();
      assert.ok(dayTwo.refresh_token && dayTwo.refresh_token!==old.refresh_token);
      assert.ok(dayTwo.expires_in > 2 * 60 * 60 && dayTwo.expires_in <= 86400 && dayTwo.expires_in * 1000 < 2 ** 31);
      assert.equal((await rpc('tools/list',{},dayTwo.access_token)).status,200);
      t.mock.timers.tick(30*86400_000);
      assert.equal(canResume(storeDir),false);
      assert.equal((await renew(dayTwo.refresh_token)).status,400);
      assert.equal((await rpc('tools/list',{},dayTwo.access_token)).status,401);
    } finally { t.mock.timers.reset(); }
    const final = await authorize();
    await active.close();
    assert.ok(hasGrants(storeDir));
    const file = readFileSync(join(storeDir,'grants.db'));
    for (const value of [final.access_token,final.refresh_token,redirectUri]) assert.ok(value && !file.includes(value));
    forgetGrants(storeDir);
    assert.equal(hasGrants(storeDir),false);
    assert.equal(canResume(storeDir),false);
    await reopen();
    assert.equal((await renew(final.refresh_token)).status,400);
    await active.close();
    forgetGrants(storeDir);
    assert.deepEqual(readFileSync(film),before);
  }
  const expiring = await startLocalOidcGate();
  t.after(() => expiring.close());
  await activateLocalOidc({ ...fixture, gate: expiring, ttlMs: 50 });
  await once(expiring.server, 'close');
  await assert.rejects(fetch(expiring.url));
});

test('dynamic registration and preflight auth diagnostics emit only fixed non-sensitive enums', async () => {
  const validRedirect = 'https://oauth-redirect.googleusercontent.com/r/openfilm-ok';
  assert.equal(parseDynamicRegistration({}, '').reason, 'missing_base_client');
  assert.equal(parseDynamicRegistration('{not-json', 'openfilm-project').reason, 'bad_json');
  assert.equal(parseDynamicRegistration('[]', 'openfilm-project').reason, 'bad_object');
  assert.equal(parseDynamicRegistration({ redirect_uris: 'not-array' }, 'openfilm-project').reason, 'redirect_format');
  assert.equal(MAX_REGISTRATION_BYTES, 8192);
  assert.equal(MAX_REGISTRATION_REDIRECTS, 16);
  const emptyProbe = parseDynamicRegistration({ redirect_uris: [] }, 'openfilm-project');
  assert.equal(emptyProbe.ok, true);
  assert.equal(emptyProbe.probe, true);
  const sixRedirects = [1, 2, 3, 4, 5, 6].map((n) => `${validRedirect}-${n}`);
  const sixParsed = parseDynamicRegistration({
    redirect_uris: [...sixRedirects, sixRedirects[0]],
  }, 'openfilm-project');
  assert.equal(sixParsed.ok, true);
  assert.deepEqual(sixParsed.metadata.redirect_uris, sixRedirects);
  assert.equal(sixParsed.primaryRedirectUri, sixRedirects[0]);
  const sixteenRedirects = Array.from({ length: 16 }, (_, i) => `${validRedirect}-${i + 1}`);
  assert.equal(parseDynamicRegistration({ redirect_uris: sixteenRedirects }, 'openfilm-project').ok, true);
  assert.equal(parseDynamicRegistration({
    redirect_uris: [...sixteenRedirects, `${validRedirect}-17`],
  }, 'openfilm-project').reason, 'redirect_count');
  assert.equal(parseDynamicRegistration({
    redirect_uris: [...sixRedirects.slice(0, 5), 'https://evil.example/r/secret-token'],
  }, 'openfilm-project').reason, 'redirect_host');
  assert.equal(parseDynamicRegistration({
    redirect_uris: ['https://evil.example/r/secret-token'],
  }, 'openfilm-project').reason, 'redirect_host');
  assert.equal(parseDynamicRegistration({
    redirect_uris: ['https://oauth-redirect.googleusercontent.com/wrong/path'],
  }, 'openfilm-project').reason, 'redirect_path');
  assert.equal(parseDynamicRegistration({
    redirect_uris: ['http://oauth-redirect.googleusercontent.com/r/openfilm-ok'],
  }, 'openfilm-project').reason, 'redirect_format');
  assert.equal(parseDynamicRegistration({
    redirect_uris: [validRedirect],
    response_types: ['token'],
  }, 'openfilm-project').reason, 'response_types');
  assert.equal(parseDynamicRegistration({
    redirect_uris: [validRedirect],
    grant_types: ['client_credentials'],
  }, 'openfilm-project').reason, 'grant_types');
  assert.equal(parseDynamicRegistration({
    redirect_uris: [validRedirect],
    token_endpoint_auth_method: 'private_key_jwt',
  }, 'openfilm-project').reason, 'auth_method');

  const makeReq = (headers, body) => {
    const stream = new PassThrough();
    stream.headers = headers;
    stream.end(body);
    return stream;
  };
  const badOrigin = await readRegistrationRequest(
    makeReq({ origin: 'https://evil.example', 'content-type': 'application/json' }, '{}'),
    'openfilm-project',
  );
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.reason, 'origin');
  const badContentType = await readRegistrationRequest(
    makeReq({ origin: 'https://gemini.google.com', 'content-type': 'text/plain' }, '{}'),
    'openfilm-project',
  );
  assert.equal(badContentType.status, 400);
  assert.equal(badContentType.reason, 'content_type');
  const tooLarge = await readRegistrationRequest(
    makeReq({ origin: 'https://gemini.google.com', 'content-type': 'application/json' }, 'x'.repeat(MAX_REGISTRATION_BYTES + 1)),
    'openfilm-project',
  );
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.reason, 'body_too_large');
  const withCharset = await readRegistrationRequest(
    makeReq({ origin: 'https://gemini.google.com', 'content-type': 'APPLICATION/JSON; Charset=UTF-8' }, JSON.stringify({ redirect_uris: [validRedirect] })),
    'openfilm-project',
  );
  assert.equal(withCharset.ok, true);
  assert.equal(withCharset.primaryRedirectUri, validRedirect);

  const resource = 'https://workbench.example.test/project/mcp';
  const baseParams = () => new URLSearchParams({
    client_id: 'openfilm-project',
    response_type: 'code',
    redirect_uri: validRedirect,
    state: 'opaque-state',
    code_challenge_method: 'S256',
    code_challenge: 'a'.repeat(43),
    scope: 'openfilm:project:review',
    resource,
  });
  assert.equal(diagnoseProjectRedirectHint(baseParams(), resource, 'openfilm-project', 'openfilm:project:review', true, true), null);
  for (const [mutate, expected] of [
    [(p) => p.set('client_id', 'other'), 'client'],
    [(p) => p.set('prompt', 'none'), 'request'],
    [(p) => p.set('code_challenge_method', 'plain'), 'pkce'],
    [(p) => p.set('scope', mcpReviewScope), 'synthetic'],
    [(p) => p.set('scope', 'unknown:scope'), 'scope'],
    [(p) => p.set('resource', 'https://other.example/mcp'), 'resource'],
    [(p) => p.set('redirect_uri', 'https://evil.example/r/bad'), 'redirect'],
  ]) {
    const p = baseParams();
    mutate(p);
    const code = diagnoseProjectRedirectHint(p, resource, 'openfilm-project', 'openfilm:project:review', true, true);
    assert.equal(code, expected);
    assert.ok(AUTH_FAILURES.includes(code));
  }
  assert.ok(REGISTER_REASONS.includes('redirect_host'));
  assert.ok(REGISTER_REASONS.includes('redirect_empty'));
});

test('DCR accepts 6 Google redirect_uris (deduplicated) and allows /auth on any registered URI while rejecting >16', async (t) => {
  const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(temp, { recursive: true });
  const data = mkdtempSync(join(temp, 'oidc-dcr-multi-'));
  const paths = dataPaths(data);
  const folder = join(paths.library, 'DcrMulti');
  makeMedia(folder);
  runLauncher(['start', '--no-open'], { data });
  t.after(() => runLauncher(['stop'], { data }));
  const { run } = await inspectStudio(paths);
  await openInStudio(run, { path: folder, now: false });
  const gate = await startLocalOidcGate();
  t.after(() => gate.close());
  const traces = [];
  const canonical = 'https://dcr-multi.example.test';
  const sixRedirects = [1, 2, 3, 4, 5, 6].map((n) => `https://oauth-redirect.googleusercontent.com/r/openfilm-multi-${n}`);
  const active = await activateLocalOidc({
    gate,
    readProject: await bindProject(folder, paths),
    origin: canonical,
    redirectUri: sixRedirects[0],
    dynamicRegistration: true,
    trace: (event) => traces.push(event),
  });
  t.after(() => active.close());

  const regRes = await fetch(gate.url + '/reg', {
    method: 'POST',
    headers: { origin: 'https://gemini.google.com', 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [...sixRedirects, sixRedirects[2]] }),
  });
  assert.equal(regRes.status, 201);
  const regBody = await regRes.json();
  assert.deepEqual(regBody.redirect_uris, sixRedirects);

  const authWith = (uri) => {
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      client_id: regBody.client_id,
      response_type: 'code',
      redirect_uri: uri,
      state: randomBytes(12).toString('base64url'),
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return fetch(gate.url + '/auth?' + query, { redirect: 'manual' });
  };

  const authFirst = await authWith(sixRedirects[0]);
  assert.equal(authFirst.status, 303);
  assert.match(authFirst.headers.get('location') ?? '', /\/interaction\//);

  const authSixth = await authWith(sixRedirects[5]);
  assert.equal(authSixth.status, 303);
  assert.match(authSixth.headers.get('location') ?? '', /\/interaction\//);

  const authUnregistered = await authWith('https://oauth-redirect.googleusercontent.com/r/openfilm-other');
  assert.equal(authUnregistered.status, 400);

  const seventeenRedirects = Array.from({ length: 17 }, (_, i) => `https://oauth-redirect.googleusercontent.com/r/openfilm-over-${i + 1}`);
  const tooManyRes = await fetch(gate.url + '/reg', {
    method: 'POST',
    headers: { origin: 'https://gemini.google.com', 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: seventeenRedirects }),
  });
  assert.equal(tooManyRes.status, 400);
  assert.ok(traces.some((e) => e.stage === 'register' && e.status === 400 && e.reason === 'redirect_count'));

  const mixedEvilRes = await fetch(gate.url + '/reg', {
    method: 'POST',
    headers: { origin: 'https://gemini.google.com', 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [...sixRedirects.slice(0, 5), 'https://evil.example/r/bad'] }),
  });
  assert.equal(mixedEvilRes.status, 400);
  assert.ok(traces.some((e) => e.stage === 'register' && e.status === 400 && e.reason === 'redirect_host'));
});

test('console keeps notices off a partially pasted approval command', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (chunk) => { text += chunk.toString(); });
  const terminal = createOperatorConsole(input, output, () => {});
  try {
    const line = terminal.next('OpenFilm> ');
    input.write('approve 01234567');
    terminal.notify('待确认通知');
    assert.doesNotMatch(text, /待确认通知/);
    input.write('89abcdef\r');
    assert.equal(await line, 'approve 0123456789abcdef');
    assert.match(text, /待确认通知/);
    let approvals = 0;
    const approve = () => { approvals++; return 'approved'; };
    assert.match(approvalFeedback('approve 0123456789abcdefapprove 0123456789abcdef', approve), /请输入/);
    assert.equal(approvals, 0);
    assert.match(approvalFeedback('approve 0123456789abcdef', approve), /检查确认结果/);
    assert.equal(approvals, 1);
  } finally {
    terminal.close();
  }
});

test('CLI writes its final local state on quit and timeout', async (t) => {
  const dir = mkdtempSync(join(WORKBENCH_ROOT, 'tests', '.tmp', 'oidc-status-'));
  for (const reason of ['operator_exit', 'timeout']) {
    await t.test(reason, async () => {
      const file = join(dir, reason + '.json');
      // This subprocess uses pipes as the test terminal. Only its test clock for the CLI shutdown is shortened.
      const bootstrap = `process.stdin.isTTY = true;
        const nativeTimeout = globalThis.setTimeout;
        if (${reason === 'timeout'}) globalThis.setTimeout = (fn, ms, ...args) =>
          nativeTimeout(fn, ms >= 7199000 && ms <= 7200000 ? 2500 : ms, ...args);`;
      const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(bootstrap),
        'src/mcp-oidc-cli.mjs', '--fixture', '--origin', 'https://workbench.example.test',
        '--redirect', 'https://oauth-redirect-test.googleusercontent.com/r/openfilm-test', '--status', file],
      { cwd: WORKBENCH_ROOT, windowsHide: true });
      const exited = once(child, 'exit');
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.stderr.resume();
      try {
        const deadline = Date.now() + 15_000;
        while (!output.includes('OpenFilm> ') && child.exitCode === null && Date.now() < deadline) await delay(20);
        assert.match(output, /OpenFilm> /);
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).phase, 'oauth_ready');
        if (reason === 'operator_exit') child.stdin.write('quit\r');
        const [code] = await Promise.race([exited, delay(10_000, [null], { ref: false })]);
        assert.equal(code, 0);
        const status = JSON.parse(readFileSync(file, 'utf8'));
        assert.equal(status.phase, 'closed');
        assert.equal(status.reason, reason);
        assert.ok(Date.parse(status.closedAt));
        assert.equal(status.mcpUrl, 'https://workbench.example.test/mcp');
        const loopback = output.match(/回环转发 (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        assert.ok(loopback);
        await assert.rejects(fetch(loopback));
      } finally {
        if (child.exitCode === null) {
          child.stdin.write('quit\r');
          await Promise.race([exited, delay(3000).then(() => child.kill())]);
        }
      }
    });
  }
});
