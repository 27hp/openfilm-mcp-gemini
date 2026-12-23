import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PLUGIN_NAME, WORKBENCH_ROOT } from '../src/config.mjs';
import { startEditorReview } from '../src/editor-review.mjs';
import { bindSyntheticProject } from '../src/mcp-project.mjs';
import { inspectStudio, studioApi } from '../src/studio.mjs';
import { startLiveFixture } from './mcp-live-fixture.mjs';

test('only the paired loopback editor can consume a current review ticket', async (t) => {
  const fixture = await startLiveFixture(join(WORKBENCH_ROOT, 'tests', '.tmp'));
  let review;
  t.after(async () => {
    try { await review?.close(); } finally { fixture.close(); }
  });
  const readProject = await bindSyntheticProject(fixture.folder);
  const { projectId } = fixture;
  const ui = join(fixture.paths.skills, PLUGIN_NAME, 'ui.js');
  const film = join(fixture.folder, 'film.html');
  const originalUi = readFileSync(ui);
  const originalFilm = readFileSync(film);
  const states = [];
  review = await startEditorReview({ fixture, readProject, onChange: (state) => states.push(state) });

  const pairing = readFileSync(ui, 'utf8').match(/\nstartReviewInbox\(([^\n]+)\);\s*$/);
  assert.ok(Boolean(pairing), 'the isolated plugin should contain a temporary pairing');
  let config;
  try { config = JSON.parse(pairing[1]); } catch { assert.fail('the temporary pairing should be valid JSON'); }
  const { url, origin, key } = config;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/editor$/.test(url));
  assert.equal(origin, new URL(fixture.editorUrl).origin);
  assert.equal(config.projectId, projectId);
  assert.ok(typeof key === 'string' && key.length > 0, 'the pairing should require a key');

  const post = (body, headers = {}) => fetch(url, {
    method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ project: projectId, ...body }),
  });
  const editor = (body) => post(body, { origin, 'x-editor-key': key });
  const plan = async (id) => JSON.stringify({ openfilm_plan: 1, project: projectId,
    rev: (await readProject()).input.rev,
    ops: [{ op: 'insert', track: 0, at: 1, clip: { id, src: 'assets/clip-b.mp4', time: [0, 1] } }],
  });
  const first = await plan('first-review');
  const submitted = await review.submit(first);
  assert.equal(submitted.status, 'pending_local_review');
  assert.equal(Object.hasOwn(submitted, 'ticket'), false);
  assert.equal((await post({ action: 'peek' })).status, 403);
  assert.equal((await post({ action: 'peek' }, { origin })).status, 403);
  assert.equal((await post({ action: 'peek' }, { origin, 'x-editor-key': 'wrong' })).status, 403);
  const otherOrigin = await post({ action: 'peek' }, { origin: 'https://unpaired.example.test', 'x-editor-key': key });
  assert.equal(otherOrigin.status, 403);
  assert.equal(otherOrigin.headers.has('access-control-allow-origin'), false);

  const peek = async () => {
    const response = await editor({ action: 'peek' });
    assert.equal(response.status, 200);
    const entry = await response.json();
    assert.equal(entry.pending, true);
    assert.ok(typeof entry.ticket === 'string' && entry.ticket.length > 0);
    return entry.ticket;
  };
  const ticket = await peek();
  assert.equal((await editor({ action: 'approve', ticket, project: 'wrong-project' })).status, 403);
  assert.equal((await editor({ action: 'approve', ticket: 'wrong-ticket' })).status, 409);
  assert.deepEqual(readFileSync(film), originalFilm);
  const approval = await editor({ action: 'approve', ticket });
  assert.equal(approval.status, 200);
  assert.deepEqual((await approval.json()).plan, JSON.parse(first));
  assert.equal((await editor({ action: 'approve', ticket })).status, 409);
  assert.equal((await editor({ action: 'result', ticket })).status, 200);
  assert.equal((await editor({ action: 'result', ticket })).status, 409);
  assert.equal((await review.submit(first)).status, 'already_prepared');
  assert.deepEqual(readFileSync(film), originalFilm, 'submission, approval and result do not edit the film');

  const stale = await plan('stale-review');
  assert.equal((await review.submit(stale)).status, 'pending_local_review');
  const staleTicket = await peek();
  const { run } = await inspectStudio(fixture.paths);
  await studioApi(run, '/api/plugins/film/projects/' + projectId + '/edit', {
    body: { ops: [{ op: 'insert', track: 0, at: 2, clip: { id: 'local-change', src: 'assets/clip-a.mp4', time: [0, 1] } }] },
  });
  const changedFilm = readFileSync(film);
  assert.notDeepEqual(changedFilm, originalFilm);
  const staleApproval = await editor({ action: 'approve', ticket: staleTicket });
  assert.equal(staleApproval.status, 409);
  assert.equal(Object.hasOwn(await staleApproval.json(), 'plan'), false);
  assert.equal((await review.submit(stale)).ok, false);
  assert.deepEqual(readFileSync(film), changedFilm);
  assert.deepEqual(states, ['pending', 'confirmed', 'applied', 'pending', 'stale']);

  await review.close();
  assert.equal(readFileSync(ui).equals(originalUi), true, 'closing removes the temporary pairing');
  assert.equal((await review.submit(first)).ok, false);
  await assert.rejects(editor({ action: 'peek' }));
});
