// Two genuine isolated Studios. Only the target finder in the disposable install is replaced.
// This test cannot start the user's desktop or add anything to the user's recent projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertInsideWorkbench, dataPaths, runtimes, WORKBENCH_ROOT } from '../src/config.mjs';
import { openInStudio, readRun, studioApi } from '../src/studio.mjs';
import { launchBrowser, makeMedia } from './helpers.mjs';

test('a real editor hands off a durable review copy and a regular folder through the authenticated plugin route', async () => {
  const tmp = join(WORKBENCH_ROOT, 'tests', '.tmp');
  mkdirSync(tmp, { recursive: true });
  const root = mkdtempSync(join(tmp, 'handoff-ui-'));
  const a = dataPaths(join(root, 'tests', '.tmp', 'gemini-live-test'));
  const b = dataPaths(join(root, 'data'));
  for (const dir of ['src', 'plugin']) cpSync(join(WORKBENCH_ROOT, dir), join(root, dir), { recursive: true });
  const desk = join(root, 'target.json');
  writeFileSync(join(root, 'src', 'desktop-target.mjs'), `
    import { readFileSync, existsSync } from 'node:fs';
    const file = ${JSON.stringify(desk)};
    export async function desktopStudio({launch}) {
      return launch && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    }`);
  const launch = (paths, cmd) => execFileSync(runtimes().node ?? process.execPath,
    [join(root, 'src', 'launcher.mjs'), cmd, '--no-open'], { windowsHide: true, timeout: 60000,
      env: { ...process.env, OPENFILM_WORKBENCH_DATA: paths.data } });
  let context;
  try {
    const folder = join(a.library, 'Synthetic Gemini');
    makeMedia(folder);
    launch(a, 'start');
    launch(b, 'start');
    const first = readRun(a.home);
    const second = readRun(b.home);
    const { project } = await openInStudio(first, { path: folder, now: false });
    await studioApi(first, '/api/plugins/film/projects/' + project.id + '/edit', {
      body: { ops: [{ op: 'insert', newTrack: 0, clip: { id: 'shot', src: 'assets/clip-a.mp4', time: [0, 1] } }] },
    });
    const file = (dir) => readFileSync(join(dir, 'film.html'), 'utf8');
    const original = file(folder);
    ({ context } = await launchBrowser(join(root, 'profile')));
    const page = context.pages()[0];
    const visit = async (run, id) => {
      await page.goto(run.origin + '/open?key=' + encodeURIComponent(run.key) + '&to=' + encodeURIComponent('/projects/' + id));
      await page.getByText('交给桌面版', { exact: true }).first().waitFor();
    };
    const click = async (expected) => {
      const response = page.waitForResponse(r => r.url().endsWith('/desktop'), { timeout: 10000 });
      await page.locator('button:visible', { hasText: '交给桌面版' }).first().click({ timeout: 8000 });
      const res = await response;
      const result = await res.json();
      assert.equal(res.status(), 200, JSON.stringify(result));
      assert.equal(JSON.stringify(result).includes('http:'), false);
      assert.equal(JSON.stringify(result).includes('\\\\'), false);
      await page.locator('.wab-box h2').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('.wab-box h2').innerText(), expected, JSON.stringify(result));
      await page.locator('.wab-box button').click();
    };
    await page.setViewportSize({ width: 960, height: 720 });
    await visit(first, project.id);
    await click('交接未完成');
    assert.deepEqual(readdirSync(b.library), []);
    writeFileSync(desk, JSON.stringify(second));
    const route = '/api/plugins/local%2Fweb-ai-bridge/projects/' + project.id + '/desktop';
    const rev = '0'.repeat(16);
    await assert.rejects(studioApi(first, route, { body: { rev, path: folder } }), { status: 400 });
    assert.equal((await studioApi(first, route, { body: { rev } })).ok, false);
    assert.deepEqual(readdirSync(b.library), []);
    await click('已将独立副本交给桌面版');
    const [name] = readdirSync(b.library);
    assert.match(name, /^Synthetic Gemini-Review-test-/);
    const saved = join(b.library, name);
    const id = readFileSync(join(saved, '.openfilm', 'id'), 'utf8').trim();
    assert.notEqual(id, project.id);
    assert.equal(file(saved), original);
    await click('已将独立副本交给桌面版');
    assert.deepEqual(readdirSync(b.library), [name]);
    await visit(second, id);
    writeFileSync(desk, JSON.stringify(first));
    await click('已交给桌面版');
    await page.waitForURL(url => url.pathname === '/', { timeout: 6000 });
    assert.equal(file(folder), original);
    assert.equal(file(saved), original);
  } finally {
    await context?.close();
    for (const paths of [a, b]) if (readRun(paths.home)) launch(paths, 'stop');
    rmSync(assertInsideWorkbench({ data: tmp }, root), { recursive: true, force: true, maxRetries: 4 });
  }
});
