import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { WORKBENCH_ROOT } from '../src/config.mjs';
import { startEditorReview } from '../src/editor-review.mjs';
import { bindSyntheticProject } from '../src/mcp-project.mjs';
import { launchBrowser } from './helpers.mjs';
import { startLiveFixture } from './mcp-live-fixture.mjs';

const temp = join(WORKBENCH_ROOT, 'tests', '.tmp');
const musicId = 'gemini-review-music';

test('Gemini review discards, applies and undoes in the isolated editor', async () => {
  const fixture = await startLiveFixture(temp);
  let review;
  let context;
  try {
    const read = await bindSyntheticProject(fixture.folder);
    const { input } = await read();
    const filmPath = join(fixture.folder, 'film.html');
    const before = readFileSync(filmPath);
    const plan = JSON.stringify({
      openfilm_plan: 1,
      project: input.projectId,
      rev: input.rev,
      summary: '为合成工程添加背景音乐',
      ops: [{ op: 'insert', newTrack: 1, at: 0,
        clip: { id: musicId, src: 'assets/music.mp3', time: [0, 1], volume: 0.2 } }],
    });

    const reviewEvents = new EventEmitter();
    review = await startEditorReview({ fixture, readProject: read, onChange: (state) => reviewEvents.emit(state) });
    ({ context } = await launchBrowser(join(dirname(dirname(fixture.folder)), 'review-chromium')));
    const page = context.pages()[0] ?? await context.newPage();
    try {
      await page.goto(fixture.editorUrl);
    } catch {
      throw new Error('无法在测试浏览器打开隔离工作台编辑器。');
    }
    const ready = page.locator('button:enabled', { hasText: '复制工程给 AI' });
    await ready.waitFor({ timeout: 30_000 });

    const pending = page.locator('.wab-box').filter({
      has: page.getByRole('heading', { name: 'Gemini 待审方案', exact: true }),
    });
    const waitForTimeline = async (expectMusic) => page.waitForFunction(async ({ id, expectMusic }) => {
      const { cut } = await import('openfilm/workbench/cut');
      const tracks = cut.state()?.film?.tracks;
      if (!tracks?.[0]?.clips.some((clip) => clip.id === 'test-shot')) return false;
      if (!expectMusic) return tracks.length === 1 && tracks[0].clips.length === 1;
      const music = tracks[1]?.clips.find((clip) => clip.id === id);
      return tracks.length === 2 && tracks[0].clips.length === 1 &&
        music?.volume === 0.2 && music.src === 'assets/music.mp3' && (music.at ?? 0) === 0;
    }, { id: musicId, expectMusic }, { timeout: 20_000 });

    await waitForTimeline(false);
    assert.equal((await review.submit(plan)).ok, true);
    await pending.waitFor({ timeout: 20_000 });
    assert.deepEqual(readFileSync(filmPath), before, 'pending review must leave film.html unchanged');
    await Promise.all([
      once(reviewEvents, 'discarded', { signal: AbortSignal.timeout(20_000) }),
      pending.getByRole('button', { name: '丢弃方案', exact: true }).click(),
    ]);
    await pending.waitFor({ state: 'hidden', timeout: 20_000 });
    assert.deepEqual(readFileSync(filmPath), before, 'discard must leave film.html unchanged');

    assert.equal((await review.submit(plan)).ok, true);
    await pending.waitFor({ timeout: 20_000 });
    assert.deepEqual(readFileSync(filmPath), before, 'resubmitting must still wait for confirmation');
    await pending.getByRole('button', { name: '确认并应用', exact: true }).click();
    const undo = page.locator('.wab-box').getByRole('button', { name: '撤销本次修改', exact: true });
    await undo.waitFor({ timeout: 20_000 });
    await ready.waitFor({ timeout: 20_000 });
    await waitForTimeline(true);
    const applied = (await read()).input.film;
    assert.deepEqual(applied.tracks[0], input.film.tracks[0]);
    assert.deepEqual(applied.tracks[1].clips.map(({ id, src, time, volume }) => ({ id, src, time, volume })), [
      { id: musicId, src: 'assets/music.mp3', time: [0, 1], volume: 0.2 },
    ]);

    const editPath = `/api/plugins/film/projects/${encodeURIComponent(input.projectId)}/edit`;
    const [undoResponse] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === editPath, { timeout: 20_000 }),
      undo.click(),
    ]);
    assert.equal(undoResponse.ok(), true, 'Studio must accept the undo edit');
    await waitForTimeline(false);
    assert.deepEqual((await read()).input.film, input.film, 'undo must restore the original film');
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
