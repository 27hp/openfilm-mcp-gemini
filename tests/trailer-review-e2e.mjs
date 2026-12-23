import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { snapshotOf } from '../plugin/web-ai-bridge/core/context.mjs';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { startEditorReview } from '../src/editor-review.mjs';
import { bindSyntheticProject, previewPlan } from '../src/mcp-project.mjs';
import { launchBrowser } from './helpers.mjs';
import { startTrailerFixture } from './mcp-live-fixture.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');

for (const creative of [false,true]) test(creative ? 'Free edit shows the actual idea and restores the original on undo' : 'Trailer fixture validates ranges and restores the original file after editor review', {
  skip: !existsSync(join(WORKBENCH_ROOT,'data/Projects/TrailerVerify/film.html')),
}, async () => {
  const fixture = await startTrailerFixture(temp);
  let review;
  let context;
  try {
    const read = await bindSyntheticProject(fixture.folder);
    const bound = await read();
    const { input } = bound;
    const before = input.film;
    const filmPath = join(fixture.folder, 'film.html');
    const filmHash = () => createHash('sha256').update(readFileSync(filmPath)).digest('hex');
    const originalHash = filmHash();
    assert.equal(snapshotOf(input).duration, 8);
    assert.equal(before.tracks.length, 8);

    const plan = (ops) => JSON.stringify({ openfilm_plan: 1, project: input.projectId, rev: input.rev, ops });
    const videoTrack = before.tracks[4];
    const musicTrack = before.tracks[5];
    const [seventh, eighth] = videoTrack.clips.slice(-2);
    const [music] = musicTrack.clips;
    assert.deepEqual([seventh.id, seventh.at, eighth.id, eighth.at], ['cut-7-D', 6.5, 'cut-8-C', 7.5]);
    assert.deepEqual([music.id, music.volume], ['bgm', 0.55]);
    const proposal = (end) => plan([{ op: 'props', edits: [
      { clip: eighth.id, prop: 'at', value: 6.5 },
      { clip: seventh.id, prop: 'at', value: 7 },
      { clip: seventh.id, prop: 'end', value: end },
      { clip: music.id, prop: 'volume', value: 0.2 },
    ] }]);
    const invalid = proposal(9);
    const corrected = proposal(2.5);
    const expected = structuredClone(before);
    expected.tracks[4].clips.splice(-2, 2, { ...eighth, at: 6.5 }, { ...seventh, at: 7 });
    expected.tracks[5].clips[0].volume = 0.2;
    const failed = previewPlan(bound, invalid).result;
    assert.equal(failed.ok, false);
    assert.match(failed.errors.join('\n'), /cut-7-D.*9s.*2\.5s.*time\[1\]/);
    const preflight = previewPlan(bound, corrected).result;
    assert.equal(preflight.ok, true);
    assert.equal(preflight.warningCount, 0);
    assert.equal(preflight.stats.duration, 8);
    assert.deepEqual([...preflight.stats.changed].sort(), [music.id, seventh.id, eighth.id].sort());
    assert.equal(filmHash(), originalHash, 'both previews leave film.html unchanged');

    review = await startEditorReview({ fixture, readProject: read, creative });
    assert.equal((await review.submit(invalid)).ok, false);
    ({ context } = await launchBrowser(join(fixture.paths.data, 'trailer-review-chromium')));
    const page = context.pages()[0] ?? await context.newPage();
    try {
      await page.goto(fixture.editorUrl);
    } catch {
      throw new Error('Could not open the isolated Trailer editor.');
    }
    const ready = page.locator('button:visible:enabled', { hasText: '复制工程给 AI' }).first();
    await ready.waitFor({ timeout: 30_000 });
    const pending = page.locator('.wab-box').filter({
      has: page.getByRole('heading', { name: 'Gemini 待审方案', exact: true }),
    });
    let text = corrected;
    if (creative) {
      const alternate = JSON.parse(plan([{ op:'props', edits:[{clip:'sfx-hit',prop:'volume',value:0.35}]}]));
      alternate.summary = '突出片头节奏，降低音效';
      text = JSON.stringify(alternate);
    }
    const result = await review.submit(text);
    assert.equal(result.status, 'pending_local_review');
    await pending.waitFor({ timeout: 20_000 });
    assert.equal(filmHash(), originalHash, 'pending review leaves film.html unchanged');
    if (creative) {
      assert.match(await pending.innerText(), /突出片头节奏，降低音效/);
      assert.match(await pending.innerText(), /sfx-hit/);
      assert.doesNotMatch(await pending.innerText(), /交换末尾两段/);
    }
    await pending.getByRole('button', { name: '确认并应用', exact: true }).click();

    await page.locator('.wab-box').getByRole('button', { name: '完成', exact: true }).click({ timeout: 20_000 });
    const undo = page.getByRole('button', { name: '撤销本次修改', exact: true });
    await undo.waitFor({ timeout: 20_000 });
    await ready.waitFor({ timeout: 20_000 });
    assert.notEqual(filmHash(), originalHash, 'approval writes film.html');
    if (creative) assert.equal((await read()).input.film.tracks[6].clips[0].volume, 0.35);
    else assert.deepEqual((await read()).input.film, expected, 'only the last two video positions and background music volume change');

    const editPath = `/api/plugins/film/projects/${encodeURIComponent(input.projectId)}/edit`;
    const [undoResponse] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === editPath, { timeout: 20_000 }),
      undo.click(),
    ]);
    assert.equal(undoResponse.ok(), true);
    assert.equal(filmHash(), originalHash, 'undo restores the original film.html bytes');
    const { input: restored } = await read();
    assert.equal(restored.rev, input.rev);
    assert.deepEqual(restored.film, before);
  } finally {
    try {
      await context?.close();
    } finally {
      try {
        await review?.close();
      } finally {
        await fixture.close();
      }
    }
  }
});
