import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDesktopFinder } from '../src/desktop-target.mjs';
import { homeTag } from '../src/studio.mjs';

const home = 'mock-desktop-home';
const run = { pid: 42, origin: 'http://127.0.0.1:3210', key: 'mock-key' };
const desktop = { app: true, home: homeTag(home) };

test('discovers the live desktop for the expected home and does not launch by default', async () => {
  const finder = createDesktopFinder({ getHome: () => home, read: () => run, isAlive: () => true,
    probe: async (origin) => { assert.equal(origin, run.origin); return desktop; },
    start: () => assert.fail('unexpected launch'),
  });
  assert.deepEqual(await finder(), run);
});

test('rejects stale, mismatched and replaced registrations', async () => {
  for (const state of [{ app: false, home: desktop.home }, { app: true, home: 'other' }, null]) {
    const finder = createDesktopFinder({ getHome: () => home, read: () => run,
      isAlive: () => true, probe: async () => state,
    });
    assert.equal(await finder(), null);
  }
  const stale = createDesktopFinder({ getHome: () => home, read: () => run, isAlive: () => false,
    probe: () => assert.fail('unexpected probe'),
  });
  assert.equal(await stale(), null);
  let current = run;
  const replaced = createDesktopFinder({ getHome: () => home, read: () => current, isAlive: () => true,
    probe: async () => { current = { ...run, key: 'rotated' }; return desktop; },
  });
  assert.equal(await replaced(), null);
});

test('concurrent launches start once and wait for the registered desktop', async () => {
  let current;
  let starts = 0;
  let waits = 0;
  const finder = createDesktopFinder({ getHome: () => home, read: () => current, isAlive: () => true,
    probe: async () => desktop, start: async () => { starts++; return true; },
    wait: async () => { if (++waits === 2) current = run; },
  });
  const results = await Promise.all([finder({ launch: true }), finder({ launch: true })]);
  assert.deepEqual(results, [run, run]);
  assert.equal(starts, 1);
  assert.equal(waits, 2);
});

test('waits without starting over a live registration and returns null on timeout or launch failure', async () => {
  let clock = 0;
  let starts = 0;
  const finder = createDesktopFinder({ getHome: () => home, read: () => run, isAlive: () => true,
    probe: async () => null, start: () => { starts++; return true; },
    now: () => clock, wait: async () => { clock += 5000; },
  });
  assert.equal(await finder({ launch: true }), null);
  assert.equal(starts, 0);
  const unavailable = createDesktopFinder({ getHome: () => home, read: () => null, start: () => false });
  assert.equal(await unavailable({ launch: true }), null);
});
