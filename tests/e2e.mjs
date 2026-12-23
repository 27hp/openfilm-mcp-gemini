// End-to-end acceptance of the workbench: the launcher starts the installed OpenFilm Studio in the workbench's
// own data folder, the workbench-only plugin is loaded, and Chrome drives the real editor: copy → apply → incremental
// → duplicate → refused → undo → stale → stop → start → reopen → undo after restart → native export.
//   node tests/e2e.mjs
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORKBENCH_ROOT, dataPaths, readOpenfilmVersion } from '../src/config.mjs';
import { blockFree } from '../src/ports.mjs';
import { health, inspectStudio, openInStudio, readRun, studioApi } from '../src/studio.mjs';
import { chatAnswer, launchBrowser, makeMedia, runLauncher } from './helpers.mjs';

const TMP = join(WORKBENCH_ROOT, 'tests', '.tmp');
const RUN = join(TMP, `e2e-${Date.now()}`);
const DATA = join(RUN, 'data');
const PROFILE = join(RUN, 'chrome');
const PROJECT = join(DATA, 'Projects', 'e2e-cut');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail: String(detail).replace(/\s+/g, ' ').slice(0, 300) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).replace(/\s+/g, ' ').slice(0, 180)}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const paths = dataPaths(DATA);
const filmText = () => (existsSync(join(PROJECT, 'film.html')) ? readFileSync(join(PROJECT, 'film.html'), 'utf8') : '');
const clipsOnDisk = () => [...filmText().matchAll(/<(?:video|audio|img|iframe)\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);

async function openEditor(page, run, id) {
  await page.goto(`${run.origin}/open?key=${run.key}&to=${encodeURIComponent(`/projects/${id}`)}`);
  await page.locator('button', { hasText: '复制工程给 AI' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
}
const clipboard = {
  read: (page) => page.evaluate(() => navigator.clipboard.readText()),
  write: (page, text) => page.evaluate((t) => navigator.clipboard.writeText(t), text),
};
async function copyContext(page) {
  await clipboard.write(page, '');
  await page.locator('button', { hasText: '复制工程给 AI' }).click();
  await page.waitForTimeout(900);
  const text = await clipboard.read(page);
  const m = /```json\r?\n([\s\S]*?)\r?\n```/.exec(text);
  return { text, snap: m ? JSON.parse(m[1]) : null };
}
async function applyText(page, text) {
  await clipboard.write(page, text);
  await page.locator('button', { hasText: '应用 AI 剪辑方案' }).click();
  const dialog = page.locator('.wab-box').first();
  await dialog.waitFor({ timeout: 20_000 });
  return { title: (await dialog.locator('h2').first().textContent()) ?? '', body: (await dialog.locator('.wab-body').first().textContent()) ?? '' };
}
const press = async (page, name) => { await page.locator('.wab-box button', { hasText: name }).first().click(); await page.waitForTimeout(1200); };
const settle = (page) => page.waitForTimeout(2500);
const cutFilm = (page) => page.evaluate(async () => {
  const { cut } = await import('openfilm/workbench/cut');
  const s = cut.state();
  return s?.film ? s.film.tracks.map((t) => ({ locked: Boolean(t.locked), clips: t.clips.map((c) => c.id) })) : null;
});
const statOrNull = (p) => { try { return statSync(p).mtimeMs; } catch { return null; } };

async function main() {
  mkdirSync(RUN, { recursive: true });
  const dailyHome = join(process.env.USERPROFILE || '', '.openfilm');
  const dailyPlugin = join(process.env.USERPROFILE || '', 'Videos', 'OpenFilm', 'Skills', 'web-ai-bridge');
  const dailyBefore = { home: statOrNull(dailyHome), plugin: statOrNull(dailyPlugin) };

  /* ── 1. first start through the launcher (bundled Node, like the .cmd) ── */
  makeMedia(PROJECT);
  const preferredFree = await blockFree(4797);
  let out = runLauncher(['start', '--no-open'], { data: DATA });
  check('launcher start exits 0 and names the Studio origin', /http:\/\/127\.0\.0\.1:\d+/.test(out), out.split('\n')[0]);
  let st = await inspectStudio(paths);
  check('Studio is running and its health home tag is the workbench home', st.running && st.said?.version === readOpenfilmVersion(), `origin=${st.run?.origin} version=${st.said?.version}`);
  check('run.json lives in the workbench data folder', existsSync(join(paths.home, 'run.json')));
  const pluginState = { installed: existsSync(join(paths.skills, 'web-ai-bridge', 'plugin.json')), prefs: JSON.parse(readFileSync(join(paths.home, 'prefs.json'), 'utf8')) };
  check('workbench-only plugin copied into data/Skills', pluginState.installed);
  check('workbench prefs allow the plugin to run', pluginState.prefs.pluginRuns?.includes('local/web-ai-bridge'));
  const port1 = Number(new URL(st.run.origin).port);
  check('preferred port or fallback when occupied', preferredFree ? port1 === 4797 : port1 !== 4797, `port=${port1}`);

  /* ── 2. register the project folder (native open) and open the editor in Chrome ── */
  const opened = await openInStudio(st.run, { path: PROJECT, now: false });
  const id = opened.project?.id;
  check('project folder registered with an id', Boolean(id) && existsSync(join(PROJECT, '.openfilm', 'id')), `id=${id}`);
  const { context } = await launchBrowser(PROFILE);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: st.run.origin });
  const page = context.pages()[0] ?? await context.newPage();
  const logs = [];
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await openEditor(page, st.run, id);
  check('editor top bar shows clipboard and desktop actions', await page.locator('button', { hasText: '应用 AI 剪辑方案' }).isVisible()
    && await page.locator('button', { hasText: '交给桌面版' }).isVisible());

  /* ── 3. copy + first cut ── */
  const first = await copyContext(page);
  check('copy: snapshot on clipboard with project id and empty timeline', first.snap?.project === id && first.snap?.tracks?.length === 0, `assets=${first.snap?.assets?.length} rev=${first.snap?.rev}`);
  check('copy: no absolute paths in what is copied', !/[A-Za-z]:[\\/]|\\\\Users|\/Users\//.test(first.text));
  const assets = first.snap?.assets ?? [];
  const a = assets.find((x) => x.path === 'assets/clip-a.mp4');
  const b = assets.find((x) => x.path === 'assets/clip-b.mp4');
  const music = assets.find((x) => x.path === 'assets/music.mp3');
  const title = assets.find((x) => x.path === 'assets/title.png');
  check('copy: all four assets listed and videos/audio probed', Boolean(a && b && music && title) && a.dur > 0 && b.dur > 0 && music.dur > 0, JSON.stringify(assets));
  const plan1 = { openfilm_plan: 1, project: id, rev: first.snap.rev, summary: '首剪：两个镜头 + 标题 + 音乐', ops: [
    { op: 'insert', clip: { src: a.id, id: 'a1', time: [0, 3] }, at: 0, track: 0 },
    { op: 'insert', clip: { src: b.id, id: 'b1', time: [0.5, 3.5] }, at: 3, track: 0 },
    { op: 'insert', clip: { src: music.id, id: 'bgm', time: [0, 6], volume: 0.5, fade: [0, 1] }, at: 0 },
    { op: 'insert', clip: { src: title.id, id: 'title', time: [0, 2] }, at: 0, newTrack: 0 },
  ] };
  let r = await applyText(page, chatAnswer(plan1));
  check('first cut applied', r.title.includes('已应用'), r.body.slice(0, 120));
  await press(page, '完成');
  await settle(page);
  check('first cut: film.html has 4 clips', clipsOnDisk().length === 4, clipsOnDisk().join(','));
  const shown1 = await cutFilm(page);
  check('first cut: editor timeline shows 4 clips on 3 tracks', shown1?.flatMap((t) => t.clips).length === 4 && shown1.length === 3, JSON.stringify(shown1));

  /* ── 4. incremental second round ── */
  const second = await copyContext(page);
  check('second copy carries the new revision and the clips', second.snap?.rev !== first.snap.rev && second.snap?.tracks?.flatMap((t) => t.clips ?? []).length === 4);
  const plan2 = { openfilm_plan: 1, project: id, rev: second.snap.rev, summary: '增量：分割、变速、音量、移动', ops: [
    { op: 'split', clip: 'a1', at: 1.5, restId: 'a1b' },
    { op: 'props', edits: [{ clip: 'a1b', prop: 'speed', value: 2 }, { clip: 'bgm', prop: 'volume', value: 0.25 }, { clip: 'b1', prop: 'volume', value: 0 }] },
    { op: 'move', clip: 'title', at: 1 },
  ] };
  r = await applyText(page, chatAnswer(plan2));
  check('incremental plan applied', r.title.includes('已应用'), r.body.slice(0, 120));
  await press(page, '完成');
  await settle(page);
  const t2 = filmText();
  check('incremental: split, speed, volume, move written as asked',
    t2.includes('id="a1b"') && /id="a1b"[^>]*speed="2"/.test(t2) && /id="bgm"[^>]*volume="0.25"/.test(t2) && /id="b1"[^>]*\bmuted\b/.test(t2) && /id="title"[^>]*at="1"/.test(t2),
    `clips=${clipsOnDisk().join(',')}`);

  /* ── 5. duplicate submit ── */
  const beforeDup = filmText();
  r = await applyText(page, chatAnswer(plan2));
  check('duplicate plan asks first and offers undo', r.title.includes('已经应用过') && await page.locator('.wab-box button', { hasText: '撤销上次 AI 修改' }).first().isVisible(), r.title);
  await press(page, '取消');
  check('duplicate cancelled: film unchanged', filmText() === beforeDup);

  /* ── 6. refused plans leave the film untouched ── */
  const snap6 = (await copyContext(page)).snap;
  const stable6 = filmText();
  r = await applyText(page, chatAnswer({ openfilm_plan: 1, project: id, rev: snap6.rev, ops: [{ op: 'insert', clip: { src: 'assets/ghost.mp4', time: [0, 1] }, at: 10 }] }));
  check('refused: unknown asset', r.title.includes('未通过校验') && /不在当前工程/.test(r.body));
  await press(page, '关闭');
  r = await applyText(page, chatAnswer({ openfilm_plan: 1, project: id, rev: snap6.rev, ops: [{ op: 'props', edits: [{ clip: 'a1', prop: 'speed', value: 0.5 }] }] }));
  check('refused: speed change causing overlap', r.title.includes('未通过校验') && /重叠/.test(r.body));
  await press(page, '关闭');
  r = await applyText(page, '```json\n{"openfilm_plan":1,"ops":[{"op":"remove" "clip":"x"}]}\n```');
  check('refused: broken JSON', r.title.includes('未通过校验') && /语法错误/.test(r.body));
  await press(page, '关闭');
  check('refused plans: film.html untouched', filmText() === stable6);

  /* ── 7. clear + recut (two steps), then undo from the result window ── */
  const beforeUndo = filmText();
  const snap7 = (await copyContext(page)).snap;
  r = await applyText(page, chatAnswer({ openfilm_plan: 1, project: id, rev: snap7.rev, summary: '清空重来', ops: [{ op: 'clear' }, { op: 'insert', clip: { src: b.id, id: 'only', time: [0, 2] }, at: 0 }] }));
  check('clear + recut applied (two write steps)', r.title.includes('已应用'));
  await settle(page);
  check('clear + recut: one clip left', clipsOnDisk().join() === 'only', clipsOnDisk().join(','));
  await press(page, '撤销本次修改');
  await settle(page);
  check('undo restores the film as it was before the apply', filmText() === beforeUndo, clipsOnDisk().join(','));

  /* ── 8. manual change meanwhile → stale plan asks, then keeps the manual change ── */
  const snap8 = (await copyContext(page)).snap;
  await page.evaluate(async (pid) => {
    const { filmOf } = await import('@openfilm/film/page');
    const f = filmOf(pid);
    const read = await f.read();
    await f.write([{ op: 'props', edits: [{ clip: 'b1', prop: 'volume', value: 0.7 }] }], read.rev);
  }, id);
  await settle(page);
  r = await applyText(page, chatAnswer({ openfilm_plan: 1, project: id, rev: snap8.rev, ops: [{ op: 'props', edits: [{ clip: 'a1b', prop: 'volume', value: 0.6 }] }] }));
  check('stale plan asks before applying', r.title.includes('有变化'), r.title);
  await press(page, '仍然应用');
  r = { title: await page.locator('.wab-box h2').first().textContent() };
  check('stale plan applied on confirm, manual change kept', r.title.includes('已应用') && /id="b1"[^>]*volume="0.7"/.test(filmText()) && /id="a1b"[^>]*volume="0.6"/.test(filmText()));
  await press(page, '完成');
  const beforeStop = filmText();
  const beforeStopClips = clipsOnDisk();
  const pidBefore = st.run.pid;

  /* ── 9. stop through the launcher; health is gone and run.json removed ── */
  out = runLauncher(['stop'], { data: DATA });
  check('launcher stop exits 0 and reports closed', out.includes('已关闭'), out.trim());
  check('after stop: health does not answer and run.json is gone', !(await health(st.run.origin, 800)) && !existsSync(join(paths.home, 'run.json')));
  const dailyMid = { home: statOrNull(dailyHome), plugin: statOrNull(dailyPlugin) };
  check('daily ~/.openfilm and daily Skills plugin untouched so far', dailyMid.home === dailyBefore.home && dailyMid.plugin === dailyBefore.plugin, JSON.stringify({ dailyBefore, dailyMid }));

  /* ── 10. start again: same port, new process, project and buttons back ── */
  out = runLauncher(['start', '--no-open'], { data: DATA });
  st = await inspectStudio(paths);
  check('second start: new Studio process', st.running && st.run.pid !== pidBefore, `pid ${pidBefore} → ${st.run?.pid}`);
  const port2 = Number(new URL(st.run.origin).port);
  check('second start keeps the fixed port (same origin for localStorage)', port2 === port1, `port=${port2}`);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: st.run.origin });
  await openEditor(page, st.run, id);
  const shown10 = await cutFilm(page);
  check('reopened editor shows the same clips as film.html', JSON.stringify(shown10?.flatMap((t) => t.clips).sort()) === JSON.stringify([...beforeStopClips].sort()), JSON.stringify(shown10));
  check('film.html on disk unchanged across restart', filmText() === beforeStop);

  /* ── 11. undo of the last apply still works after the restart ── */
  await clipboard.write(page, '');
  await page.locator('button', { hasText: '应用 AI 剪辑方案' }).click();
  await page.locator('.wab-box').first().waitFor({ timeout: 15_000 });
  check('empty clipboard opens the paste dialog with the undo entry', await page.locator('.wab-box button', { hasText: '撤销上次 AI 修改' }).first().isVisible());
  await page.locator('.wab-box button', { hasText: '撤销上次 AI 修改' }).first().click();
  await settle(page);
  const afterUndo = filmText();
  check('undo after restart restores the film before the last apply', /id="b1"[^>]*volume="0.7"/.test(afterUndo) && !/id="a1b"[^>]*volume="0.6"/.test(afterUndo) && /id="a1b"[^>]*speed="2"/.test(afterUndo), clipsOnDisk().join(','));

  /* ── 12. native video export through OpenFilm's own exports route ── */
  const exp = await studioApi(st.run, `/api/plugins/film/projects/${encodeURIComponent(id)}/exports`, { method: 'POST', body: { kind: 'video', shortEdge: 360 } });
  const job0 = exp.export;
  check('export job accepted by OpenFilm', Boolean(job0?.id), JSON.stringify(job0).slice(0, 160));
  let job = job0;
  const deadline = Date.now() + 150_000;
  while (job && !['done', 'failed', 'cancelled'].includes(job.status) && Date.now() < deadline) {
    await sleep(1000);
    const q = await studioApi(st.run, `/api/plugins/film/projects/${encodeURIComponent(id)}/exports?view=queue`, { method: 'GET' });
    job = q.exports?.find((x) => x.id === job0.id) ?? job;
  }
  const exportFile = job?.out ?? job?.outputs?.[0] ?? null;
  check('native export finishes', job?.status === 'done', `status=${job?.status} keys=${Object.keys(job ?? {}).join(',')}`);
  check('exported file exists in the workbench exports folder', Boolean(exportFile && existsSync(exportFile) && statSync(exportFile).size > 1000 && String(exportFile).startsWith(paths.exports)), `${exportFile} size=${exportFile && existsSync(exportFile) ? statSync(exportFile).size : 0}`);

  /* ── 13. isolation final check ── */
  const dailyAfter = { home: statOrNull(dailyHome), plugin: statOrNull(dailyPlugin) };
  check('daily ~/.openfilm and daily Skills plugin untouched by the whole run', dailyAfter.home === dailyBefore.home && dailyAfter.plugin === dailyBefore.plugin, JSON.stringify({ dailyBefore, dailyAfter }));
  check('all workbench state is inside the data folder', ['home', 'Projects', 'Skills', 'Saved', 'exports', 'logs'].every((d) => existsSync(join(DATA, d))));

  await page.screenshot({ path: join(RUN, 'e2e-final.png') });
  await context.close();
  writeFileSync(join(TMP, 'e2e-results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  console.log(`\n${results.filter((x) => x.ok).length}/${results.length} passed`);
  if (logs.length) console.log('page errors:', logs.slice(0, 5));
  return results.every((x) => x.ok);
}

let ok = false;
try {
  ok = await main();
} catch (e) {
  check('e2e ran to the end', false, e instanceof Error ? `${e.message}` : String(e));
  console.error(e);
} finally {
  try { runLauncher(['stop'], { data: DATA }); } catch { /* already stopped */ }
  writeFileSync(join(TMP, 'e2e-results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
}
process.exit(ok ? 0 : 1);
