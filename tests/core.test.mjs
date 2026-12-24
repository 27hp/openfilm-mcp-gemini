import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { safeFilmSrc } from '../src/mcp-project.mjs';
import { execFileSync } from 'node:child_process';
// Unit tests of the bridge's core, run against OpenFilm 0.5.7's OWN edit code (plugins/film/server/ops.mjs and
// lib/film-doc.mjs read straight from the installed app), so every simulated edit is the one Studio would make.
//   node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readPlan, relaxJson, PlanError } from '../plugin/web-ai-bridge/core/plan.mjs';
import { snapshotOf, contextText, assetsOf } from '../plugin/web-ai-bridge/core/context.mjs';
import { compilePlan, planHash } from '../plugin/web-ai-bridge/core/compile.mjs';
import { restoreOps } from '../plugin/web-ai-bridge/core/restore.mjs';
import { assetId, fileKind, normalizeFilmSrc, stable } from '../plugin/web-ai-bridge/core/media.mjs';

const OPENFILM = process.env.OPENFILM_DIR || 'C:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm';
const film = (p) => import(pathToFileURL(join(OPENFILM, 'plugins/film', p)).href);
const { applyOps } = await film('server/ops.mjs');
const { readFilm, filmHtml, readFilmFile } = await film('lib/film-doc.mjs');

/* a fictional project: ten shots, a song, a logo */
const FILES = [
  ...Array.from({ length: 10 }, (_, i) => ({ path: `assets/shot${i + 1}.mp4`, name: `shot${i + 1}.mp4`, kind: 'video', durationMs: 8000 + i * 1000, w: 1920, h: 1080, fps: 30, size: 1, mtimeMs: 1, dir: '' })),
  { path: 'assets/song.mp3', name: 'song.mp3', kind: 'audio', durationMs: 60000, size: 1, mtimeMs: 1, dir: '' },
  { path: 'assets/logo.png', name: 'logo.png', kind: 'image', w: 512, h: 512, size: 1, mtimeMs: 1, dir: '' },
  { path: 'notes.txt', name: 'notes.txt', kind: 'other', size: 1, mtimeMs: 1, dir: '' },
];
const ASSETS = assetsOf(FILES);
const A = (path) => assetId(path);
const env = (filmValue, rev = 'r1') => ({ projectId: 'p1', rev, film: filmValue, assets: ASSETS, applyOps });
const plan = (ops, extra = {}) => ({ openfilm_plan: 1, project: 'p1', rev: 'r1', ops, ...extra });
const ok = (r) => { assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n')); return r; };
const bad = (r, re) => { assert.equal(r.ok, false, 'expected the plan to be refused'); assert.match(r.errors.join('\n'), re); return r; };
/** the film as OpenFilm would write and read it back: what Studio's server does with the result */
const roundTrip = (v) => { const read = readFilmFile(filmHtml(v)); assert.deepEqual(read.problems, []); return read.value; };

const firstCut = () => ok(compilePlan(plan([
  { op: 'insert', clip: { src: A('assets/shot1.mp4'), id: 's1', time: [1, 4] }, at: 0 },
  { op: 'insert', clip: { src: A('assets/shot2.mp4'), id: 's2', time: [0, 2.5] }, at: 3, track: 0 },
  { op: 'insert', clip: { src: 'assets/logo.png', id: 'logo', time: [0, 2] }, at: 0.5, newTrack: 0 },
  { op: 'insert', clip: { src: A('assets/song.mp3'), id: 'bgm', time: [0, 5.5], volume: 0.6, fade: [0, 1] }, at: 0 },
]), env(null))).after;

test('reads a plan out of chat text: fences, comments, trailing commas, curly quotes', () => {
  const text = 'Sure! Here is the plan:\n```json\n{\n  // a comment\n  \u201copenfilm_plan\u201d: 1, "project": "p1", "rev": "r1",\n  "ops": [ {"op": "remove", "clip": "a"}, ],\n}\n```\nEnjoy.';
  const { plan: p } = readPlan(text);
  assert.equal(p.project, 'p1');
  assert.equal(p.ops.length, 1);
  assert.equal(relaxJson('{"u":"http://x.y/z", /* c */ "a":[1,2,],}'), '{"u":"http://x.y/z",  "a":[1,2]}');
  assert.deepEqual(readPlan('[{"op":"remove","clip":"a"}]').plan, { ops: [{ op: 'remove', clip: 'a' }] });
});

test('says why a paste is not a plan', () => {
  assert.throws(() => readPlan(''), PlanError);
  assert.throws(() => readPlan('```json\n{"ops": [ {"op": "remove" "clip": "a"} ]}\n```'), /语法错误/);
  assert.throws(() => readPlan('```json\n{"openfilm_context":1,"project":"p1"}\n```'), /工程快照/);
  assert.throws(() => readPlan('hello'), /没有在剪贴板中找到/);
});

test('relaxing JSON keeps Chinese quotes inside values and straightens curly quotes used as delimiters', () => {
  assert.equal(relaxJson('{"summary":"用了“推拉”镜头",}'), '{"summary":"用了“推拉”镜头"}');
  assert.equal(relaxJson('{“summary”: “镜头”, “a”:1,}'), '{"summary": "镜头", "a":1}');
  const proper = '```json\n{"openfilm_plan":1,"project":"p1","rev":"r1","summary":"用了“推拉”镜头","ops":[{"op":"remove","clip":"a"},],}\n```';
  assert.equal(readPlan(proper).plan.summary, '用了“推拉”镜头');
  const curly = '```json\n{“openfilm_plan”:1,“project”:“p1”,“rev”:“r1”,“ops”:[{“op”:“remove”,“clip”:“a”},]}\n```';
  assert.equal(readPlan(curly).plan.ops[0].clip, 'a');
});

test('accepts track:0 on an empty film, a unique file name and Windows slashes; refuses an ambiguous name', () => {
  const r = ok(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot1.mp4'), id: 'a', time: [0, 2] }, at: 0, track: 0 }]), env(null)));
  assert.equal(r.after.tracks.length, 1);
  assert.equal(r.after.tracks[0].clips[0].id, 'a');
  assert.match(r.warnings.join(), /新轨道/);
  const named = ok(compilePlan(plan([{ op: 'insert', clip: { src: 'shot2.mp4', id: 'b', time: [0, 2] }, at: 0 }]), env(null)));
  assert.equal(named.after.tracks[0].clips[0].src, 'assets/shot2.mp4');
  const win = ok(compilePlan(plan([{ op: 'insert', clip: { src: 'assets\\shot3.mp4', id: 'c', time: [0, 2] }, at: 0 }]), env(null)));
  assert.equal(win.after.tracks[0].clips[0].src, 'assets/shot3.mp4');
  const before = firstCut();
  const added = ok(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot4.mp4'), id: 'x', time: [0, 1] }, at: 10, track: 3 }]), env(before)));
  assert.equal(added.after.tracks.length, 4);
  assert.equal(added.after.tracks[3].clips[0].id, 'x');
  const dup = assetsOf([...FILES, { path: 'other/shot1.mp4', kind: 'video', durationMs: 5000 }]);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: 'shot1.mp4', time: [0, 1] }, at: 0 }]), { ...env(null), assets: dup }), /不在当前工程中/);
});

test('normalizes Windows page paths, keeps query parameters, and accepts numeric-leading page aliases', () => {
  assert.equal(normalizeFilmSrc('scenes\\123-title.html?take=wide'), 'scenes/123-title.html?take=wide');
  assert.equal(fileKind('scenes/123-title.html?take=wide'), 'page');
  const pageAssets = assetsOf([{ path: 'scenes/123-title.html', name: '123-title.html', kind: 'mg', durationMs: 2000 }]);
  const pageEnv = { projectId: 'p1', rev: 'r1', film: null, assets: pageAssets, applyOps };
  const html = '<!doctype html><html><body><script>window.film = { frame(t) {} };</script></body></html>';
  const result = ok(compilePlan(plan([
    { op: 'page', path: 'scenes\\123-title.html', id: '123-title', html },
    { op: 'insert', clip: { id: 'pageClip', src: '123-title', time: [0, 1] }, at: 0, newTrack: 0 },
  ]), pageEnv));
  assert.equal(result.after.tracks[0].clips[0].src, 'scenes/123-title.html');
  assert.equal(result.pageWrites[0].path, 'scenes/123-title.html');
});

test('recognizes media extensions after literal hash characters in local filenames', () => {
  assert.equal(fileKind('assets/北京 #夜景#航拍..._0.mp4'), 'video');
  assert.equal(fileKind('assets/北京 #夜景#航拍..._0.mp4#t=1,3'), 'video');
  assert.equal(fileKind('assets/2026.12#北京#航拍.mp4'), 'video');
  assert.equal(fileKind('assets/2026.12#北京#航拍.mp4#t=0,2'), 'video');
  assert.equal(fileKind('assets/v1.5#国贸.mp4'), 'video');
  assert.equal(fileKind('scenes/hud#1.html#t=0,2'), 'page');
  assert.equal(fileKind('assets/song#demo.mp3#track=2&t=1,3'), 'sound');
});

test('writes literal hash filenames as escaped film URLs and reads them back losslessly', () => {
  const path = 'assets/2026.12#北京#航拍.mp4';
  const files = assetsOf([...FILES, { path, kind: 'video', durationMs: 5000 }]);
  const result = ok(compilePlan(plan([{
    op: 'insert',
    clip: { id: 'hash-shot', src: assetId(path), time: [0, 2] },
    at: 0,
    newTrack: 0,
  }]), { ...env(null), assets: files }));
  assert.equal(result.after.tracks[0].clips[0].src, path);
  const html = filmHtml(result.after);
  assert.match(html, /src="assets\/2026\.12%23北京%23航拍\.mp4#t=0,2"/);
  const read = readFilmFile(html);
  assert.deepEqual(read.problems, []);
  assert.equal(read.value.tracks[0].clips[0].src, path);
});

test('the snapshot is compact, stable and private', () => {
  const after = firstCut();
  const snap = snapshotOf({ projectId: 'p1', name: 'Demo', rev: 'r2', film: after, files: [...FILES, { path: 'saved/x.mp4', kind: 'video', bundle: {} }], fps: 30 });
  assert.equal(snap.project, 'p1');
  assert.equal(snap.assets.length, 12, 'media only: no notes.txt, nothing of Saved');
  assert.equal(snap.assets.find((a) => a.path === 'assets/shot1.mp4').id, assetId('assets/shot1.mp4'));
  assert.equal(assetId('assets/shot1.mp4'), assetId('assets/shot1.mp4'));
  const text = contextText({ projectId: 'p1', rev: 'r2', film: after, files: FILES, fps: 30 });
  assert.doesNotMatch(text, /[A-Z]:\\\\|\/Users\/|\\\\Users\\\\/);
  const clips = snap.tracks.flatMap((t) => t.clips ?? []);
  assert.deepEqual(clips.map((c) => c.id).sort(), ['bgm', 'logo', 's1', 's2']);
  assert.equal(clips.find((c) => c.id === 's2').len, 2.5);
  assert.equal(snap.duration, 5.5);
  assert.ok(text.length < 9000, `context text ${text.length} chars`);
});

test('first cut on an empty project: video, picture over it, music under it', () => {
  const after = firstCut();
  const v = roundTrip(after);
  assert.equal(v.tracks.length, 3);
  assert.deepEqual(v.tracks[0].clips.map((c) => c.id), ['logo']);
  assert.deepEqual(v.tracks[1].clips.map((c) => [c.id, c.at ?? 0, c.time]), [['s1', 0, [1, 4]], ['s2', 3, [0, 2.5]]]);
  const bgm = v.tracks[2].clips[0];
  assert.equal(bgm.volume, 0.6);
  assert.deepEqual(bgm.overrides, [{ fade: [0, 1] }]);
  assert.deepEqual(readFilm(after).problems, []);
});

test('a batch of twelve shots in one plan', () => {
  const ops = [];
  let at = 0;
  for (let i = 0; i < 12; i++) {
    const n = (i % 10) + 1;
    ops.push({ op: 'insert', clip: { src: A(`assets/shot${n}.mp4`), id: `c${i}`, time: [i * 0.5, i * 0.5 + 1.25] }, at, track: i ? 0 : undefined });
    at += 1.25;
  }
  ops[0] = { ...ops[0] }; delete ops[0].track;
  ops.push({ op: 'insert', clip: { src: A('assets/song.mp3'), id: 'music', time: [0, at] }, at: 0 });
  const r = ok(compilePlan(plan(ops), env(null)));
  assert.equal(r.stats.inserted.length, 13);
  assert.equal(r.after.tracks[0].clips.length, 12);
  assert.equal(r.stats.duration, 15);
  roundTrip(r.after);
});

test('editing an existing cut: move, split, trim, speed, volume, remove', () => {
  const before = firstCut();
  const r = ok(compilePlan(plan([
    { op: 'split', clip: 's1', at: 1.5, restId: 's1b' },
    { op: 'props', edits: [{ clip: 's1b', prop: 'speed', value: 2 }, { clip: 'bgm', prop: 'volume', value: 0.3 }, { clip: 's2', prop: 'start', value: 0.5 }] },
    { op: 'move', clip: 's2', at: 2.25 },
    { op: 'remove', clip: 'logo' },
  ]), env(before)));
  const v = roundTrip(r.after);
  const s1 = v.tracks[0].clips.find((c) => c.id === 's1');
  const s1b = v.tracks[0].clips.find((c) => c.id === 's1b');
  assert.deepEqual(s1.time, [1, 2.5]);
  assert.deepEqual(s1b.time, [2.5, 4]);
  assert.equal(s1b.at, 1.5);
  assert.equal(s1b.speed, 2);
  assert.equal(v.tracks.length, 2, 'the logo track, emptied, goes');
  assert.deepEqual(r.stats.removed, ['logo']);
  assert.deepEqual(r.stats.inserted, ['s1b']);
  assert.ok(r.stats.changed.includes('s1') && r.stats.changed.includes('s2') && r.stats.changed.includes('bgm'));
});

test('a stale plan is flagged, a plan of another project refused', () => {
  const before = firstCut();
  const r = ok(compilePlan(plan([{ op: 'remove', clip: 'logo' }], { rev: 'old' }), env(before, 'r2')));
  assert.equal(r.stale, true);
  assert.equal(ok(compilePlan(plan([{ op: 'remove', clip: 'logo' }], { rev: 'r2' }), env(before, 'r2'))).stale, false);
  bad(compilePlan(plan([{ op: 'remove', clip: 'logo' }], { project: 'other' }), env(before)), /另一个工程/);
  bad(compilePlan({ ops: [{ op: 'remove', clip: 'logo' }] }, env(before)), /缺少 project/);
});

test('refuses what does not exist or does not fit', () => {
  const before = firstCut();
  bad(compilePlan(plan([{ op: 'insert', clip: { src: 'assets/nope.mp4', time: [0, 1] }, at: 0 }]), env(before)), /不在当前工程中/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: 'm9zzzzz', time: [0, 1] }, at: 0 }]), env(before)), /不在当前工程中/);
  bad(compilePlan(plan([{ op: 'remove', clip: 'ghost' }]), env(before)), /OpenFilm 拒绝.*ghost/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot1.mp4'), time: [5, 9] }, at: 20, track: 0 }]), env(before)), /出点 9s 超出素材时长 8s/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot1.mp4'), time: [3, 2] }, at: 20 }]), env(before)), /出点必须大于入点/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot3.mp4'), time: [0, 2] }, at: 1, track: 1 }]), env(before)), /重叠/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: 'assets/logo.png' }, at: 8 }]), env(before)), /图片必须写 time/);
  bad(compilePlan(plan([{ op: 'props', edits: [{ clip: 's1', prop: 'speed', value: 0.01 }] }]), env(before)), /0\.1~100/);
  bad(compilePlan(plan([{ op: 'props', edits: [{ clip: 's1', prop: 'speed', value: 0.5 }] }]), env(before)), /重叠/);
  bad(compilePlan(plan([{ op: 'split', clip: 's1', at: 9 }]), env(before)), /不在片段 "s1" 的范围内/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot1.mp4'), id: 's1', time: [0, 1] }, at: 30 }]), env(before)), /已被其他片段使用/);
});

test('runs nothing but timeline edits', () => {
  const before = firstCut();
  bad(compilePlan(plan([{ op: 'fields', clip: 's1', fields: { onload: 'alert(1)' } }]), env(before)), /不支持的操作 "fields"/);
  bad(compilePlan(plan([{ op: 'keyframes', set: { x: 'from{}' } }]), env(before)), /不支持的操作/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot5.mp4'), time: [0, 1], attrs: { onclick: 'x' } }, at: 30 }]), env(before)), /不支持的字段：attrs/);
  bad(compilePlan(plan([{ op: 'props', edits: [{ clip: 's1', prop: 'style', value: 'background: url(http://evil/x)' }] }]), env(before)), /不允许/);
  bad(compilePlan(plan([{ op: 'props', edits: [{ clip: 's1', prop: 'onload', value: 'x' }] }]), env(before)), /不支持属性/);
  bad(compilePlan(plan([{ op: 'track', track: 0, field: 'locked', value: false }]), env(before)), /只能设置 hidden 或 muted/);
  ok(compilePlan(plan([{ op: 'props', edits: [{ clip: 's1', prop: 'style', value: 'filter: brightness(1.2) saturate(1.1)' }] }]), env(before)));
});

test('locked tracks stay as they are', () => {
  const before = firstCut();
  before.tracks[1].locked = true; /* the video track */
  bad(compilePlan(plan([{ op: 'remove', clip: 's1' }]), env(before)), /锁定/);
  bad(compilePlan(plan([{ op: 'props', edits: [{ clip: 's2', prop: 'volume', value: 0 }] }]), env(before)), /锁定/);
  bad(compilePlan(plan([{ op: 'insert', clip: { src: A('assets/shot4.mp4'), time: [0, 1] }, at: 10, track: 1 }]), env(before)), /锁定/);
  bad(compilePlan(plan([{ op: 'track', track: 1, field: 'muted', value: true }]), env(before)), /锁定/);
  /* clear leaves the locked track alone */
  const r = ok(compilePlan(plan([{ op: 'clear' }]), env(before)));
  assert.deepEqual(r.stats.removed.sort(), ['bgm', 'logo']);
  assert.equal(r.after.tracks.length, 1);
  assert.equal(r.after.tracks[0].locked, true);
});

test('clear then cut again, reusing the ids', () => {
  const before = firstCut();
  const r = ok(compilePlan(plan([
    { op: 'clear' },
    { op: 'insert', clip: { src: A('assets/shot9.mp4'), id: 's1', time: [0, 3] }, at: 0 },
    { op: 'insert', clip: { src: A('assets/shot8.mp4'), id: 's2', time: [0, 3] }, at: 3, track: 0 },
  ]), env(before)));
  const v = roundTrip(r.after);
  assert.equal(v.tracks.length, 1);
  assert.deepEqual(v.tracks[0].clips.map((c) => c.src), ['assets/shot9.mp4', 'assets/shot8.mp4']);
});

test('copies a clip with from, slips forgiven (fields beside op, in/out)', () => {
  const before = firstCut();
  const r = ok(compilePlan(plan([
    { op: 'insert', from: 's2', at: 10, track: 1 },
    { op: 'insert', src: A('assets/shot7.mp4'), in: 1, out: 2, at: 12.5, track: 1, id: 'flat' },
  ]), env(before)));
  const ids = r.after.tracks[1].clips.map((c) => c.id);
  assert.ok(ids.includes('flat'));
  assert.equal(r.stats.inserted.length, 2);
  assert.deepEqual(r.after.tracks[1].clips.find((c) => c.id === 'flat').time, [1, 2]);
});

test('puts the film back exactly as it was (restore after a plan)', () => {
  const before = firstCut();
  before.tracks[0].attrs = { 'data-name': 'Titles' };
  before.tracks[2].muted = true;
  const r = ok(compilePlan(plan([
    { op: 'split', clip: 's1', at: 2 },
    { op: 'remove', clip: 'logo' },
    { op: 'insert', clip: { src: A('assets/shot6.mp4'), time: [0, 1] }, at: 0, newTrack: 0 },
    { op: 'props', edits: [{ clip: 'bgm', prop: 'volume', value: 1.5 }, { clip: 's2', prop: 'track', value: { insert: 3 } }] },
    { op: 'stage', w: 1080, h: 1920 },
  ]), env(before)));
  assert.notEqual(stable(r.after), stable(before));
  const back = applyOps(JSON.parse(JSON.stringify(r.after)), restoreOps(before, r.after));
  assert.equal(stable(back), stable(before));
  /* restoring onto the empty film, and from an empty film */
  const fromEmpty = applyOps(JSON.parse(JSON.stringify(before)), restoreOps({ stage: before.stage, tracks: [] }, before));
  assert.equal(fromEmpty.tracks.length, 0);
});

test('a plan has one fingerprint', () => {
  const p = plan([{ op: 'remove', clip: 'a' }]);
  assert.equal(planHash(p), planHash(JSON.parse(JSON.stringify(p))));
  assert.notEqual(planHash(p), planHash(plan([{ op: 'remove', clip: 'b' }])));
});

test('onboard check-only exits with environment readiness and dev launchers are relocated', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, ['scripts/onboard.mjs', '--check-only'], {
    cwd: root, encoding: 'utf8', timeout: 10000, windowsHide: true,
  }));
  assert.equal(typeof result.openfilm.ready, 'boolean');
  assert.equal(result.oidc.version, '9.16.2');
  assert.equal(typeof result.ngrok.systemConfigDetected, 'boolean');
  for (const name of ['Gemini 联调助手.cmd', '启动 Gemini 工作台.cmd', ...[
    '启动工作台', '停止工作台', '在桌面版打开工程', '首次配置运行环境',
  ].flatMap(base => [base + '.cmd', base + '.command'])]) {
    assert.ok(existsSync(new URL('../scripts/dev/' + name, import.meta.url)));
    assert.ok(!existsSync(new URL('../' + name, import.meta.url)));
  }
});

test('scene HTML sources may contain a literal hash', () => {
  assert.equal(safeFilmSrc('scenes/hud#1.html'), true);
  assert.equal(safeFilmSrc('scenes/hud#1.html?mode=dark'), true);
  assert.equal(safeFilmSrc('assets/video.mp4#t=2,3'), true);
  assert.equal(safeFilmSrc('/scenes/hud#1.html'), false);
});
