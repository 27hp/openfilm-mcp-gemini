// Project handoff test: a project cut in the workbench's isolated environment is opened in a DIFFERENT OpenFilm
// environment through OpenFilm's own `openfilm open <folder>` (the same mechanism as the desktop app's
// File › Open Project… / the `openfilm open` command), continued there, saved, and opened again in the workbench.
//   node tests/handoff.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPENFILM_DIR, WORKBENCH_ROOT, buildEnv, dataPaths, runtimes } from '../src/config.mjs';
import { choosePort } from '../src/ports.mjs';
import { health, homeTag, inspectStudio, openInStudio, startStudio, stopStudio } from '../src/studio.mjs';
import { chatAnswer, launchBrowser, makeMedia, runLauncher } from './helpers.mjs';

const TMP = join(WORKBENCH_ROOT, 'tests', '.tmp');
const RUN = join(TMP, `handoff-${Date.now()}`);
const A = join(RUN, 'workbench');
const B = join(RUN, 'other-env');
const PROFILE_A = join(RUN, 'chrome-a');
const PROFILE_B = join(RUN, 'chrome-b');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail: String(detail).replace(/\s+/g, ' ').slice(0, 300) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).replace(/\s+/g, ' ').slice(0, 180)}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const node = runtimes().node ?? process.execPath;
const cli = join(OPENFILM_DIR, 'bin', 'openfilm.mjs');
const filmOf = (folder) => readFileSync(join(folder, 'film.html'), 'utf8');
const clipsOf = (html) => [...html.matchAll(/<(?:video|audio|img|iframe)\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);

function openfilmOpen(folder, env) {
  return spawnSync(node, [cli, 'open', folder], { env, encoding: 'utf8', timeout: 40_000, windowsHide: true });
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
const cutFilm = (page) => page.evaluate(async () => {
  const { cut } = await import('openfilm/workbench/cut');
  const s = cut.state();
  return s?.film ? s.film.tracks.map((t) => t.clips.map((c) => c.id)) : null;
});
const projectFiles = (page, id) => page.evaluate(async (pid) => {
  const { project } = await import('openfilm/studio');
  return (project(pid).get()?.files ?? []).map((f) => ({ path: f.path, kind: f.kind, durationMs: f.durationMs, w: f.w, h: f.h, fps: f.fps }));
}, id);

async function main() {
  mkdirSync(RUN, { recursive: true });
  const pathsA = dataPaths(A);
  const pathsB = dataPaths(B);
  const project = join(pathsA.library, 'handoff-film');
  makeMedia(project);

  /* ── 1. workbench A: native CLI registers the folder, editor cuts it through the plugin ── */
  let out = runLauncher(['start', '--no-open'], { data: A });
  check('workbench A started', /工作台已启动/.test(out), out.split('\n')[0]);
  let stA = await inspectStudio(pathsA);
  const envA = buildEnv({ data: pathsA, port: Number(new URL(stA.run.origin).port) });
  const cliOpen = openfilmOpen(project, envA);
  check('workbench: `openfilm open <folder>` succeeds', cliOpen.status === 0 && cliOpen.stdout.includes(project), (cliOpen.stdout || cliOpen.stderr).replace(/\s+/g, ' ').slice(0, 160));
  const id = readFileSync(join(project, '.openfilm', 'id'), 'utf8').trim();
  check('project got its native id', /^[\w-]{6,40}$/.test(id), id);

  let { context } = await launchBrowser(PROFILE_A);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stA.run.origin });
  let page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${stA.run.origin}/open?key=${stA.run.key}&to=${encodeURIComponent(`/projects/${id}`)}`);
  await page.locator('button', { hasText: '复制工程给 AI' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const first = await copyContext(page);
  const assets = first.snap?.assets ?? [];
  const a = assets.find((x) => x.path === 'assets/clip-a.mp4');
  const b = assets.find((x) => x.path === 'assets/clip-b.mp4');
  const music = assets.find((x) => x.path === 'assets/music.mp3');
  check('workbench snapshot has the three assets with probed durations', Boolean(a && b && music) && a.dur === 5 && b.dur === 6 && music.dur === 20, JSON.stringify(assets));
  const plan = { openfilm_plan: 1, project: id, rev: first.snap.rev, summary: '交接测试：两镜头 + 音乐', ops: [
    { op: 'insert', clip: { src: a.id, id: 'a1', time: [0, 3] }, at: 0, track: 0 },
    { op: 'insert', clip: { src: b.id, id: 'b1', time: [0, 2.5] }, at: 3, track: 0 },
    { op: 'insert', clip: { src: music.id, id: 'bgm', time: [0, 5.5], volume: 0.6, fade: [0, 1] }, at: 0 },
  ] };
  await clipboard.write(page, chatAnswer(plan));
  await page.locator('button', { hasText: '应用 AI 剪辑方案' }).click();
  await page.locator('.wab-box h2', { hasText: '已应用' }).waitFor({ timeout: 20_000 });
  await page.locator('.wab-box button', { hasText: '完成' }).click();
  await page.waitForTimeout(2500);
  const htmlA = filmOf(project);
  check('workbench: film.html written with 3 clips and relative asset paths', clipsOf(htmlA).join() === 'a1,b1,bgm' && /src="assets\/clip-a\.mp4#t=0,3"/.test(htmlA) && !/[A-Za-z]:[\\/]/.test(htmlA), clipsOf(htmlA).join(','));
  const filesA = await projectFiles(page, id);
  check('workbench: project media probed (duration, size, fps)', filesA.some((f) => f.path === 'assets/clip-a.mp4' && f.durationMs === 5000 && f.w === 640 && f.h === 360 && f.fps === 30) && filesA.some((f) => f.path === 'assets/music.mp3' && f.durationMs === 20000), JSON.stringify(filesA.filter((f) => f.path.startsWith('assets/'))));
  const shownA = await cutFilm(page);
  check('workbench editor timeline shows the 3 clips', JSON.stringify(shownA) === JSON.stringify([['a1', 'b1'], ['bgm']]), JSON.stringify(shownA));
  await context.close();

  out = runLauncher(['stop'], { data: A });
  check('workbench A closed before handoff', out.includes('已关闭') && !existsSync(join(pathsA.home, 'run.json')));
  const beforeHandoff = filmOf(project);

  /* ── 2. another OpenFilm environment (its own home/library, like the daily one): open the SAME folder natively ── */
  const portB = await choosePort({ preferred: 5200 });
  const pathsB2 = dataPaths(B);
  for (const d of [pathsB2.data, pathsB2.home, pathsB2.library, pathsB2.skills, pathsB2.saved, pathsB2.exports, pathsB2.trash, pathsB2.logs]) mkdirSync(d, { recursive: true });
  const envB = buildEnv({ data: pathsB2, port: portB });
  const runB = await startStudio({ paths: pathsB2, env: envB, openfilmDir: OPENFILM_DIR, logFile: join(pathsB2.logs, 'studio.log') });
  const [healthA, healthB] = await Promise.all([health(stA.run.origin, 500), health(runB.origin, 500)]);
  check('other environment Studio started on its own port/home', runB.origin !== stA.run.origin
    && healthB?.home === homeTag(pathsB2.home) && healthA?.home !== homeTag(pathsA.home), runB.origin);
  const openedB = await openInStudio(runB, { path: project, now: false });
  check('other environment: native open API accepts the same project folder', openedB.project?.id === id && openedB.project?.path === project);
  check('project id unchanged after opening elsewhere', readFileSync(join(project, '.openfilm', 'id'), 'utf8').trim() === id);
  check('film.html byte-identical after opening elsewhere', filmOf(project) === beforeHandoff);
  const stateB = JSON.parse(readFileSync(join(pathsB2.home, 'studio.json'), 'utf8'));
  check('other environment registered the external folder in its own state (not copied into its library)', stateB.recent.some((r) => r.id === id && r.path === project) && !readdirSync(pathsB2.library).includes('handoff-film'), JSON.stringify(stateB.recent.filter((r) => r.id === id)));

  ({ context } = await launchBrowser(PROFILE_B));
  page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${runB.origin}/open?key=${runB.key}&to=${encodeURIComponent(`/projects/${id}`)}`);
  await page.waitForURL(new RegExp(`/projects/${id}`), { timeout: 30_000 });
  await page.waitForTimeout(3500);
  const shownB = await cutFilm(page);
  check('other environment editor shows the same timeline', JSON.stringify(shownB) === JSON.stringify([['a1', 'b1'], ['bgm']]), JSON.stringify(shownB));
  const filesB = await projectFiles(page, id);
  check('other environment probes the same media durations', filesB.some((f) => f.path === 'assets/clip-a.mp4' && f.durationMs === 5000) && filesB.some((f) => f.path === 'assets/clip-b.mp4' && f.durationMs === 6000) && filesB.some((f) => f.path === 'assets/music.mp3' && f.durationMs === 20000), JSON.stringify(filesB.filter((f) => f.path.startsWith('assets/'))));

  /* continue editing there (the desktop user's manual edit), saved to the same film.html */
  await page.evaluate(async (pid) => {
    const { filmOf: fOf } = await import('@openfilm/film/page');
    const f = fOf(pid);
    const read = await f.read();
    await f.write([
      { op: 'props', edits: [{ clip: 'a1', prop: 'volume', value: 0.8 }, { clip: 'bgm', prop: 'volume', value: 0.4 }] },
      { op: 'split', clip: 'b1', at: 4, time: [0, 1], restTime: [1, 2.5], restId: 'b2' },
    ], read.rev);
  }, id);
  await page.waitForTimeout(2500);
  const edited = filmOf(project);
  check('edit made in the other environment is saved to film.html', /id="a1"[^>]*volume="0.8"/.test(edited) && /id="bgm"[^>]*volume="0.4"/.test(edited) && edited.includes('id="b2"'), clipsOf(edited).join(','));
  await context.close();
  const stoppedB = await stopStudio(pathsB2);
  check('other environment Studio stopped', stoppedB.stopped === true || stoppedB.reason === 'not-running');

  /* ── 3. back in the workbench: the continued project opens with the other environment's edits ── */
  out = runLauncher(['start', '--no-open'], { data: A });
  stA = await inspectStudio(pathsA);
  check('workbench A restarted', /工作台已启动/.test(out) && stA.running);
  ({ context } = await launchBrowser(PROFILE_A));
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stA.run.origin });
  page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${stA.run.origin}/open?key=${stA.run.key}&to=${encodeURIComponent(`/projects/${id}`)}`);
  await page.locator('button', { hasText: '复制工程给 AI' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2000);
  const shownA2 = await cutFilm(page);
  check('workbench editor shows the clips continued elsewhere', JSON.stringify(shownA2) === JSON.stringify([['a1', 'b1', 'b2'], ['bgm']]), JSON.stringify(shownA2));
  check('film.html in the workbench carries the edits made elsewhere', /id="a1"[^>]*volume="0.8"/.test(filmOf(project)) && /id="bgm"[^>]*volume="0.4"/.test(filmOf(project)) && filmOf(project) === edited);
  const snap = await copyContext(page);
  check('workbench can copy the continued project for AI again', snap.snap?.project === id && snap.snap?.tracks?.flatMap((t) => t.clips ?? []).length === 4, `clips=${snap.snap?.tracks?.flatMap((t) => t.clips ?? []).map((c) => c.id)}`);
  await page.screenshot({ path: join(RUN, 'handoff-back-in-workbench.png') });
  await context.close();

  writeFileSync(join(TMP, 'handoff-results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  console.log(`\n${results.filter((x) => x.ok).length}/${results.length} passed`);
  return results.every((x) => x.ok);
}

let ok = false;
try {
  ok = await main();
} catch (e) {
  check('handoff test ran to the end', false, e instanceof Error ? `${e.message}` : String(e));
  console.error(e);
} finally {
  try { runLauncher(['stop'], { data: A }); } catch { /* not running */ }
  try { await stopStudio(dataPaths(B)); } catch { /* not running */ }
  writeFileSync(join(TMP, 'handoff-results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
}
process.exit(ok ? 0 : 1);
