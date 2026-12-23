// The bridge's flow (copy → prepare → apply → undo) on a film kept in memory, written with OpenFilm's own applyOps,
// including a write refused halfway through a two-step plan (the steps written are taken back).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createBridge } from '../plugin/web-ai-bridge/core/bridge.mjs';
import { assetId, stable } from '../plugin/web-ai-bridge/core/media.mjs';

const OPENFILM = process.env.OPENFILM_DIR || 'C:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm';
const { applyOps } = await import(pathToFileURL(join(OPENFILM, 'plugins/film/server/ops.mjs')).href);

function fakeStudio() {
  let value = null, n = 0, failOn = 0, writes = 0;
  const rev = () => (value ? `r${n}` : 'none');
  return {
    filmOf: () => ({
      read: async () => ({ text: '', rev: rev(), value: value && JSON.parse(JSON.stringify(value)), problems: [], missing: !value }),
      write: async (ops, base) => {
        writes++;
        if (failOn && writes === failOn) throw new Error('simulated refusal');
        if (base !== rev()) throw new Error('409 changed');
        value = applyOps(JSON.parse(JSON.stringify(value ?? { stage: { w: 1920, h: 1080 }, tracks: [] })), ops);
        n++;
        return { rev: rev(), value, rebased: false };
      },
    }),
    files: [
      { path: 'assets/a.mp4', kind: 'video', durationMs: 10000 },
      { path: 'assets/b.mp4', kind: 'video', durationMs: 10000 },
    ],
    get value() { return value; },
    failAt(k) { failOn = writes + k; },
  };
}

const answer = (p) => `好的：\n\`\`\`json\n${JSON.stringify(p)}\n\`\`\``;

test('copy, apply, duplicate, undo', async () => {
  const s = fakeStudio();
  const b = createBridge({ filmOf: s.filmOf, filesOf: () => s.files, applyOps });
  const c = await b.copy('p');
  assert.match(c.text, /"openfilm_context":1/);
  const plan = { openfilm_plan: 1, project: 'p', rev: c.rev, ops: [{ op: 'insert', clip: { src: assetId('assets/a.mp4'), id: 'x', time: [0, 2] }, at: 0 }] };
  const prep = await b.prepare('p', answer(plan));
  assert.equal(prep.result.ok, true);
  assert.equal(prep.duplicate, false);
  await b.apply('p', prep);
  assert.equal(s.value.tracks[0].clips[0].id, 'x');
  const again = await b.prepare('p', answer(plan));
  assert.equal(again.duplicate, true);
  assert.equal(again.result.ok, false, 'its clip ids are taken now: it would not apply cleanly anyway');
  await b.undo('p');
  assert.equal(s.value.tracks.length, 0);
  assert.equal(b.last('p'), null);
  /* back at the revision it was made for: may be applied again, not a duplicate */
});

test('a step refused after the first: what was written is taken back', async () => {
  const s = fakeStudio();
  const b = createBridge({ filmOf: s.filmOf, filesOf: () => s.files, applyOps });
  const c0 = await b.copy('p');
  await b.apply('p', await b.prepare('p', answer({ openfilm_plan: 1, project: 'p', rev: c0.rev, ops: [{ op: 'insert', clip: { src: 'assets/a.mp4', id: 'keep', time: [0, 3] }, at: 0 }] })));
  const before = stable(s.value);
  const c1 = await b.copy('p');
  const prep = await b.prepare('p', answer({ openfilm_plan: 1, project: 'p', rev: c1.rev, ops: [{ op: 'clear' }, { op: 'insert', clip: { src: 'assets/b.mp4', time: [0, 1] }, at: 0 }] }));
  assert.equal(prep.result.batches.length, 2);
  s.failAt(2); /* the second step's write is refused */
  await assert.rejects(b.apply('p', prep), /已自动恢复/);
  assert.equal(stable(s.value), before);
});

test('a write refused on the first step changes nothing', async () => {
  const s = fakeStudio();
  const b = createBridge({ filmOf: s.filmOf, filesOf: () => s.files, applyOps });
  const c0 = await b.copy('p');
  const prep = await b.prepare('p', answer({ openfilm_plan: 1, project: 'p', rev: c0.rev, ops: [{ op: 'insert', clip: { src: 'assets/a.mp4', time: [0, 3] }, at: 0 }] }));
  s.failAt(1);
  await assert.rejects(b.apply('p', prep), /拒绝/);
  assert.equal(s.value, null);
});

test('with a full or blocked localStorage the last apply is still kept in memory for undo and duplicate checks', async () => {
  const s = fakeStudio();
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); } };
  const b = createBridge({ filmOf: s.filmOf, filesOf: () => s.files, applyOps, storage: blocked });
  const c0 = await b.copy('p');
  const thePlan = { openfilm_plan: 1, project: 'p', rev: c0.rev, ops: [{ op: 'insert', clip: { src: 'assets/a.mp4', id: 'x', time: [0, 3] }, at: 0 }] };
  await b.apply('p', await b.prepare('p', answer(thePlan)));
  assert.ok(b.last('p'));
  assert.equal((await b.prepare('p', answer(thePlan))).duplicate, true);
  await b.undo('p');
  assert.equal(s.value.tracks.length, 0);
  assert.equal(b.last('p'), null);

  /* the full snapshot does not fit (quota), only the record without `last` is written: undo still works this session */
  const s2 = fakeStudio();
  const store = new Map();
  const small = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => { if (v.includes('"last":{')) throw new Error('quota'); store.set(k, v); },
  };
  const b2 = createBridge({ filmOf: s2.filmOf, filesOf: () => s2.files, applyOps, storage: small });
  const c1 = await b2.copy('p');
  await b2.apply('p', await b2.prepare('p', answer({ openfilm_plan: 1, project: 'p', rev: c1.rev, ops: [{ op: 'insert', clip: { src: 'assets/a.mp4', id: 'y', time: [0, 3] }, at: 0 }] })));
  assert.ok(JSON.stringify(b2.last('p')).includes('"tracks":[]'), 'the film before the apply is kept in memory');
  await b2.undo('p');
  assert.equal(s2.value.tracks.length, 0);
});

test('undo rejects a revision changed while the confirmation was open', async () => {
  const s = fakeStudio();
  const b = createBridge({ filmOf: s.filmOf, filesOf: () => s.files, applyOps });
  const rev = await b.revision('p');
  const plan = { openfilm_plan: 1, project: 'p', rev,
    ops: [{ op: 'insert', clip: { id: 'keep', src: 'assets/a.mp4', time: [0, 2] }, at: 0 }] };
  await b.apply('p', await b.prepare('p', answer(plan)));
  const expectedRev = await b.revision('p');
  const expectedLast = b.last('p');
  await s.filmOf().write([{ op: 'props', edits: [{ clip: 'keep', prop: 'volume', value: 0.5 }] }], expectedRev);
  const current = stable(s.value);
  await assert.rejects(b.undo('p', { expectedRev, expectedLast }), /重新确认撤销/);
  assert.equal(stable(s.value), current);
  assert.equal(b.last('p'), expectedLast);
});
