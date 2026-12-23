import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataPaths } from '../src/config.mjs';
import { handoff } from '../src/desktop-handoff.mjs';

function fixture(t) {
  const paths = dataPaths(mkdtempSync(join(tmpdir(), 'openfilm-handoff-')));
  t.after(() => rmSync(paths.data, { recursive: true, force: true }));
  const project = { id: 'proj12345678', path: join(paths.library, 'Demo') };
  mkdirSync(join(project.path, '.openfilm'), { recursive: true });
  writeFileSync(join(project.path, '.openfilm', 'id'), project.id);
  writeFileSync(join(project.path, 'film.html'), 'v1');
  return { paths, project, rev: createHash('sha256').update('v1').digest('hex').slice(0, 16) };
}

test('rejects outside folders, id mismatch and stale revisions before launch', async (t) => {
  const args = fixture(t);
  const { project } = args;
  const deps = { find: () => assert.fail('unexpected launch') };
  for (const patch of [{ path: args.paths.data }, { id: 'other' }]) {
    await assert.rejects(handoff({ ...args, project: { ...project, ...patch } }, deps), /工作台工程库/);
  }
  await assert.rejects(handoff({ ...args, rev: '0'.repeat(16) }, deps), /已变化/);
});

test('a timeline changed during startup is never sent to the desktop', async (t) => {
  const args = fixture(t);
  await assert.rejects(handoff(args, {
    find: async () => {
      writeFileSync(join(args.project.path, 'film.html'), 'v2');
      return {};
    },
    open: () => assert.fail('unexpected open'),
  }), /已变化/);
});

test('checks destination identity and never returns a desktop credential or filesystem path', async (t) => {
  const args = fixture(t);
  const find = async () => ({ key: 'sensitive' });
  for (const project of [{ ...args.project, id: 'wrong' }, { ...args.project, path: args.paths.data }, null]) {
    await assert.rejects(handoff(args, { find, open: async () => ({ project }) }), /未能确认/);
  }
  await assert.rejects(handoff(args, { find, open: async () => { throw new Error('sensitive'); } }),
    (e) => !e.message.includes('sensitive') && e.message.includes('未能确认'));
  const result = await handoff(args, { find, open: async (_, options) => {
    assert.deepEqual(options, { path: args.project.path, now: false, waitForPage: true });
    return { project: args.project, pages: 1, url: 'sensitive' };
  } });
  assert.deepEqual(result, { ok: true, copied: false, name: 'Demo', visible: true });
});
