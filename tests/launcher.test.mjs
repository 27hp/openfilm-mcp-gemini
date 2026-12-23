// Launcher integration with the real installed OpenFilm Studio: port conflict without touching the other listener,
// repeated start (no second Studio), status/list/doctor, stop, then start again on the fixed port.
//   node --test tests/launcher.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { dataPaths, WORKBENCH_ROOT } from '../src/config.mjs';
import { blockFree, portFree } from '../src/ports.mjs';
import { inspectStudio, openInStudio, readRun } from '../src/studio.mjs';
import { makeMedia, runLauncher } from './helpers.mjs';

const testDir = join(WORKBENCH_ROOT, 'tests', '.tmp');
mkdirSync(testDir, { recursive: true });
const temp = (prefix) => mkdtempSync(join(testDir, `${prefix}-`));

test('port conflict, repeated start, status/list/doctor, stop and restart on the fixed port', async () => {
  const data = join(temp('launcher'), 'data');
  const paths = dataPaths(data);
  const env = { data };
  let listeners = [];
  try {
    /* occupy the preferred 4797–4799 block if it is free, as another program would */
    let occupied = false;
    if (await blockFree(4797)) {
      for (let i = 0; i < 3; i++) {
        const s = createServer((sock) => sock.end('other'));
        await new Promise((res, rej) => { s.once('error', rej); s.listen(4797 + i, '127.0.0.1', res); });
        listeners.push(s);
      }
      occupied = true;
    }

    let out = runLauncher(['start', '--no-open'], env);
    assert.match(out, /工作台已启动/);
    let st = await inspectStudio(paths);
    assert.equal(st.running, true);
    const port = Number(new URL(st.run.origin).port);
    if (occupied) {
      assert.notEqual(port, 4797, 'the taken block is skipped');
      assert.ok(port >= 5100 && port <= 5183, `chosen fallback block ${port}`);
      assert.ok(listeners.every((s) => s.listening), 'the other listeners were not touched');
    } else {
      assert.ok(port > 0);
    }
    const pid = st.run.pid;

    /* second start: no new Studio, same process */
    out = runLauncher(['start', '--no-open'], env);
    assert.match(out, /已在运行/);
    st = await inspectStudio(paths);
    assert.equal(st.run.pid, pid, 'same Studio process');

    /* status --json / list --json / doctor */
    const status = JSON.parse(runLauncher(['status', '--json'], env));
    assert.equal(status.running, true);
    assert.equal(status.origin, st.run.origin);
    assert.equal(status.plugin.installed, true);
    assert.equal(status.plugin.allowed, true);
    assert.equal(status.projects, 0);
    assert.deepEqual(JSON.parse(runLauncher(['list', '--json'], env)), []);
    const doctor = runLauncher(['doctor'], env);
    assert.match(doctor, /全部通过/);

    /* a project appears in the workbench library list */
    const folder = join(paths.library, 'launcher-demo');
    makeMedia(folder);
    const opened = await openInStudio(st.run, { path: folder, now: false });
    assert.ok(opened.project?.id);
    const list = JSON.parse(runLauncher(['list', '--json'], env));
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'launcher-demo');
    assert.equal(list[0].path, folder);

    /* stop */
    out = runLauncher(['stop'], env);
    assert.match(out, /已关闭/);
    assert.equal((await inspectStudio(paths)).running, false);
    assert.equal(existsSync(join(paths.home, 'run.json')), false);
    if (occupied) assert.ok(listeners.every((s) => s.listening), 'stop touched nothing else');

    /* the conflicting listeners go away: the workbench returns to its fixed port (4797 when it was free) */
    await Promise.all(listeners.map((s) => new Promise((res) => s.close(res))));
    listeners = [];
    if (occupied) assert.equal(await portFree(4797), true);
    out = runLauncher(['start', '--no-open'], env);
    assert.match(out, /工作台已启动/);
    st = await inspectStudio(paths);
    assert.equal(Number(new URL(st.run.origin).port), occupied ? 4797 : port);
    assert.equal(readRun(paths.home).origin, st.run.origin);

    out = runLauncher(['stop'], env);
    assert.match(out, /已关闭/);
  } finally {
    try { runLauncher(['stop'], env); } catch { /* not running */ }
    await Promise.all(listeners.map((s) => new Promise((res) => s.close(res))));
  }
});
