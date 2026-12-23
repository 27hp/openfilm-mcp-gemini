// The shipped examples are valid plans (01 → 02 → 03 applied in turn), and 04 is refused, with OpenFilm's own ops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { compilePlan } from '../plugin/web-ai-bridge/core/compile.mjs';
import { assetsOf } from '../plugin/web-ai-bridge/core/context.mjs';

const OPENFILM = process.env.OPENFILM_DIR || 'C:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm';
const { applyOps } = await import(pathToFileURL(join(OPENFILM, 'plugins/film/server/ops.mjs')).href);
const EX = join(dirname(fileURLToPath(import.meta.url)), '..', 'examples');
const files = [
  ...Array.from({ length: 12 }, (_, i) => ({ path: `assets/shot${String(i + 1).padStart(2, '0')}.mp4`, kind: 'video', durationMs: (4 + ((i + 1) % 4)) * 1000 })),
  { path: 'assets/music.mp3', kind: 'audio', durationMs: 40000 },
  { path: 'assets/title.png', kind: 'image', w: 800, h: 200 },
];
const assets = assetsOf(files);
const load = (n) => ({ ...JSON.parse(readFileSync(join(EX, n), 'utf8')), project: 'p', rev: 'r' });

test('examples 01, 02, 03 apply in turn; 04 is refused', () => {
  let film = null;
  for (const name of ['01-first-cut.json', '02-incremental.json', '03-clear-and-recut.json']) {
    const r = compilePlan(load(name), { projectId: 'p', rev: 'r', film, assets, applyOps });
    assert.equal(r.ok, true, `${name}: ${r.errors?.join('\n')}`);
    film = r.after;
  }
  const bad = compilePlan(load('04-refused-example.json'), { projectId: 'p', rev: 'r', film, assets, applyOps });
  assert.equal(bad.ok, false);
});
