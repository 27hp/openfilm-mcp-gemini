// End-to-end tests for OpenFilm AI Workbench 2.0 protocol extensions:
//   - P0.2: fit ("cover"|"contain"), native transitions (cut-*, dip-*, dissolve, move-*), built-in text component
//   - P0.3: capabilities introspection & sanitized field-level error diagnostics
// Runs directly against real OpenFilm 0.5.8 `applyOps`, `readFilm`, `filmHtml`, and `readFilmFile`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { OPENFILM_DIR } from '../src/config.mjs';
import { compilePlan } from '../plugin/web-ai-bridge/core/compile.mjs';
import { assetsOf, snapshotOf } from '../plugin/web-ai-bridge/core/context.mjs';
import { restoreOps } from '../plugin/web-ai-bridge/core/restore.mjs';
import { assetId, stable } from '../plugin/web-ai-bridge/core/media.mjs';
import {
  BUILTIN_TEXT_SRC, BUILTIN_WHITE_SRC, TEXT_IN, TEXT_LOOP, TEXT_OUT,
  capabilitiesOf, resolveTransition,
} from '../plugin/web-ai-bridge/core/capabilities.mjs';
import { callProjectTool, previewPlan } from '../src/mcp-project.mjs';

const filmModule = (p) => import(pathToFileURL(join(OPENFILM_DIR, 'plugins/film', p)).href);
const { applyOps } = await filmModule('server/ops.mjs');
const { readFilm, filmHtml, readFilmFile } = await filmModule('lib/film-doc.mjs');

const FILES = [
  { path: 'assets/odd.mp4', name: 'odd.mp4', kind: 'video', durationMs: 8000, w: 1906, h: 1080, fps: 30 },
  { path: 'assets/wide1.mp4', name: 'wide1.mp4', kind: 'video', durationMs: 10000, w: 1920, h: 1080, fps: 30, audioMs: 10000 },
  { path: 'assets/wide2.mp4', name: 'wide2.mp4', kind: 'video', durationMs: 10000, w: 1920, h: 1080, fps: 30, audioMs: 10000 },
  { path: 'assets/wide3.mp4', name: 'wide3.mp4', kind: 'video', durationMs: 10000, w: 1920, h: 1080, fps: 30, audioMs: 10000 },
  { path: 'assets/nodim.mp4', name: 'nodim.mp4', kind: 'video', durationMs: 6000 },
  { path: 'assets/bgm.mp3', name: 'bgm.mp3', kind: 'audio', durationMs: 30000 },
  { path: 'assets/bgm2.mp3', name: 'bgm2.mp3', kind: 'audio', durationMs: 30000 },
  { path: 'assets/still.png', name: 'still.png', kind: 'image', w: 1080, h: 1920 },
];
const ASSETS = assetsOf(FILES);
const A = (p) => assetId(p);
const env = (filmValue, rev = 'r1') => ({ projectId: 'p-v2', rev, film: filmValue, assets: ASSETS, applyOps });
const makePlan = (ops, extra = {}) => ({ openfilm_plan: 1, project: 'p-v2', rev: 'r1', ops, ...extra });

/** Verify the compiled film passes OpenFilm 0.5.8 readFilm + filmHtml + readFilmFile with ZERO problems. */
function roundTrip(value) {
  const checked = readFilm(structuredClone(value));
  assert.deepEqual(checked.problems, [], `readFilm problems: ${checked.problems.join('; ')}`);
  const html = filmHtml(value);
  const read = readFilmFile(html);
  assert.deepEqual(read.problems, [], `readFilmFile problems: ${read.problems.join('; ')}`);
  return { value: read.value, html };
}

function twoShotTimeline() {
  const r = compilePlan(makePlan([
    { op: 'insert', clip: { id: 's1', src: A('assets/wide1.mp4'), time: [0, 3] }, at: 0, newTrack: 0 },
    { op: 'insert', clip: { id: 's2', src: A('assets/wide2.mp4'), time: [2, 5] }, at: 3, track: 0 },
    { op: 'insert', clip: { id: 's3', src: A('assets/wide3.mp4'), time: [0, 3] }, at: 6, track: 0 },
  ]), env(null));
  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  return r.after;
}

/* ── 1. fit: "cover" | "contain" ── */

test('fit: "cover" eliminates black bars on 1906x1080 -> 1920x1080 and crops landscape into 1080x1920 portrait', () => {
  const oddRes = compilePlan(makePlan([
    { op: 'insert', clip: { id: 'odd', src: A('assets/odd.mp4'), time: [0, 3], fit: 'cover' }, at: 0, newTrack: 0 },
  ]), env(null));
  assert.equal(oddRes.ok, true, oddRes.ok ? '' : oddRes.errors.join('\n'));
  const oddClip = roundTrip(oddRes.after).value.tracks[0].clips[0];
  assert.equal(oddClip.box.w, 1920);
  assert.ok(oddClip.box.h >= 1088, `expected height >= 1088, got ${oddClip.box.h}`);
  assert.equal(oddClip.box.x, 0);
  assert.equal(oddClip.box.y, -4);

  /* Combined with op: "stage" earlier in the same plan */
  const portraitRes = compilePlan(makePlan([
    { op: 'stage', w: 1080, h: 1920 },
    { op: 'insert', clip: { id: 'cov', src: A('assets/wide1.mp4'), time: [0, 2], fit: 'cover' }, at: 0, newTrack: 0 },
    { op: 'insert', clip: { id: 'con', src: A('assets/wide2.mp4'), time: [0, 2], fit: 'contain' }, at: 2, track: 0 },
  ]), env(null));
  assert.equal(portraitRes.ok, true, portraitRes.ok ? '' : portraitRes.errors.join('\n'));
  const v = roundTrip(portraitRes.after).value;
  const cov = v.tracks[0].clips.find((c) => c.id === 'cov');
  const con = v.tracks[0].clips.find((c) => c.id === 'con');
  assert.equal(cov.box.h, 1920);
  assert.ok(cov.box.w >= 3413);
  assert.ok(cov.box.x < -1000 && cov.box.y === 0);
  assert.equal(con.box.w, 1080);
  assert.equal(con.box.h, 608);
  assert.equal(con.box.x, 0);
  assert.equal(con.box.y, 656);
});

test('fit warns gracefully when dimensions are unknown and rejects conflict with box or invalid values', () => {
  const unknownDim = compilePlan(makePlan([
    { op: 'insert', clip: { id: 'nd', src: A('assets/nodim.mp4'), time: [0, 2], fit: 'cover' }, at: 0, newTrack: 0 },
  ]), env(null));
  assert.equal(unknownDim.ok, true);
  assert.match(unknownDim.warnings.join('\n'), /缺少宽高/);
  assert.equal(unknownDim.after.tracks[0].clips[0].box, undefined);

  const conflict = compilePlan(makePlan([
    { op: 'insert', clip: { id: 'c1', src: A('assets/wide1.mp4'), time: [0, 2], fit: 'cover', box: { x: 0, y: 0, w: 1920, h: 1080 } }, at: 0 },
  ]), env(null));
  assert.equal(conflict.ok, false);
  assert.equal(conflict.errorDetails[0].code, 'CONFLICTING_FIELDS');
  assert.equal(conflict.errorDetails[0].path, 'ops[0].clip.fit');

  const badFit = compilePlan(makePlan([
    { op: 'insert', clip: { id: 'c2', src: A('assets/wide1.mp4'), time: [0, 2], fit: 'stretch' }, at: 0 },
  ]), env(null));
  assert.equal(badFit.ok, false);
  assert.equal(badFit.errorDetails[0].path, 'ops[0].clip.fit');
  assert.deepEqual(badFit.errorDetails[0].allowed, ['cover', 'contain']);
});

/* ── 2. Native Transitions (cut-*, dip-*, dissolve, move-*) ── */

test('cut-* transitions (cut-zoom-through, cut-whip-left) preserve exact beat timestamps and pass OpenFilm readFilmFile', () => {
  const before = twoShotTimeline();
  const r = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'cut-zoom-through', duration: 0.4 },
    { op: 'transition', from: 's2', to: 's3', type: 'cut-whip-left', duration: 0.3 },
  ]), env(before));
  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  const { value: v } = roundTrip(r.after);
  assert.equal(v.tracks.length, 1);
  assert.deepEqual(v.tracks[0].clips.map((c) => c.at ?? 0), [0, 3, 6], 'cut-* must not shift clip timestamps');
  assert.ok(v.keyframes['motion-out-cut-zoom-through']);
  assert.ok(v.keyframes['motion-in-cut-zoom-through']);
  assert.ok(v.keyframes['motion-out-cut-whip-left']);
  assert.ok(v.keyframes['motion-in-cut-whip-left']);
  assert.match(v.tracks[0].clips[0].style, /motion-out-cut-zoom-through 0\.2s .* calc\(var\(--clip-length\) - 0\.2s\) forwards/);
  assert.match(v.tracks[0].clips[1].style, /motion-in-cut-zoom-through 0\.2s .* backwards/);
  assert.match(v.tracks[0].clips[1].style, /motion-out-cut-whip-left 0\.15s .* forwards/);
  /* Undo via restoreOps cleans up keyframes cleanly */
  const restored = applyOps(structuredClone(r.after), restoreOps(before, r.after));
  assert.equal(stable(roundTrip(restored).value), stable(roundTrip(before).value));
});

test('dip-black and dip-white (flash alias) compile natively without shifting clips', () => {
  const before = twoShotTimeline();
  const r = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'dip-black', duration: 0.6 },
    { op: 'transition', from: 's2', to: 's3', type: 'flash', duration: 0.4 },
  ]), env(before));
  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  const { value: v } = roundTrip(r.after);
  assert.equal(v.tracks.length, 2, 'white page placed on track below');
  assert.deepEqual(v.tracks[0].clips.map((c) => c.at ?? 0), [0, 3, 6]);
  assert.deepEqual(v.tracks[0].clips[0].overrides, [{ fade: [0, 0.3] }]);
  assert.deepEqual(v.tracks[0].clips[1].overrides, [{ fade: [0.3, 0.2] }]);
  assert.deepEqual(v.tracks[0].clips[2].overrides, [{ fade: [0.2, 0] }]);
  const white = v.tracks[1].clips[0];
  assert.equal(white.src, BUILTIN_WHITE_SRC);
  assert.equal(white.at, 5.8);
  assert.deepEqual(white.time, [0, 0.4]);
});

test('overlap transitions (dissolve & push-left -> move-push-left) create linked head+rest and support chaining & non-ripple handle', () => {
  const before = twoShotTimeline();
  /* Chained dissolve + push-left with standard ripple */
  const r = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'dissolve', duration: 0.5 },
    { op: 'transition', from: 's2', to: 's3', type: 'push-left', duration: 0.4 },
  ]), env(before));
  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  const { value: v } = roundTrip(r.after);
  assert.equal(v.tracks.length, 2, 'both transition heads share the upper transition track');
  /* Upper track holds heads s2 and s3 */
  const heads = v.tracks[0].clips;
  assert.deepEqual(heads.map((c) => c.id), ['s2', 's3']);
  assert.equal(heads[0].at, 2.5);
  assert.deepEqual(heads[0].time, [2, 2.5]);
  assert.deepEqual(heads[0].overrides, [{ fade: [0.5, 0] }]);
  assert.ok(heads[0].attrs?.['data-link']);
  /* Second head (push-left) uses OpenFilm motion-cut-in-push-left */
  assert.match(heads[1].style, /motion-cut-in-push-left 0\.4s .* backwards/);
  assert.ok(v.keyframes['motion-cut-in-push-left']);
  assert.ok(v.keyframes['motion-cut-out-push-left']);
  /* Main track holds s1, s2-2, s3-2 seamlessly touching */
  const main = v.tracks[1].clips;
  assert.deepEqual(main.map((c) => c.id), ['s1', 's2-2', 's3-2']);
  assert.equal(main[1].attrs?.['data-link'], heads[0].attrs?.['data-link']);
  assert.match(main[1].style, /motion-cut-out-push-left 0\.4s .* calc\(var\(--clip-length\) - 0\.4s\) forwards/);

  /* Non-ripple with handle on s2 (s2 starts at source 2s, so it has 2s handle!) */
  const noRipple = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'dissolve', duration: 0.5, ripple: false },
  ]), env(before));
  assert.equal(noRipple.ok, true, noRipple.ok ? '' : noRipple.errors.join('\n'));
  const nv = roundTrip(noRipple.after).value;
  assert.deepEqual(nv.tracks[1].clips.map((c) => [c.id, c.at ?? 0]), [['s1', 0], ['s2', 3], ['s3', 6]], 'non-ripple with handle keeps exact beat alignment');
  const head = nv.tracks[0].clips[0];
  assert.equal(head.at, 2.5);
  assert.deepEqual(head.time, [1.5, 2]);
  assert.equal(head.attrs?.['data-link'], nv.tracks[1].clips[1].attrs?.['data-link']);
});

test('transition validation rejects invalid type, non-adjacent clips, different tracks, and excessive duration', () => {
  const before = twoShotTimeline();
  const badType = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'star-wipe-9000' },
  ]), env(before));
  assert.equal(badType.ok, false);
  assert.equal(badType.errorDetails[0].code, 'INVALID_TRANSITION_TYPE');
  assert.equal(badType.errorDetails[0].path, 'ops[0].type');

  const notAdjacent = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's3', type: 'dissolve', duration: 0.4 },
  ]), env(before));
  assert.equal(notAdjacent.ok, false);
  assert.equal(notAdjacent.errorDetails[0].code, 'TRANSITION_NOT_ADJACENT');

  const tooLong = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'dissolve', duration: 3.5 },
  ]), env(before));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.errorDetails[0].code, 'TRANSITION_DURATION_EXCEEDED');
  assert.equal(tooLong.errorDetails[0].path, 'ops[0].duration');

  /* Resolve alias check */
  assert.equal(resolveTransition('push-left')?.type, 'move-push-left');
  assert.equal(resolveTransition('zoom-in')?.type, 'move-zoom-in');
  assert.equal(resolveTransition('flash')?.type, 'dip-white');
  assert.equal(resolveTransition('fade-black')?.type, 'dip-black');
});

/* ── 3. Built-in Text Component + XSS/CSS Injection Defense ── */

test('op: "text" compiles to native OpenFilm text.html with data-props, --clip-length, SmileySans, animations, and zero problems', () => {
  const before = twoShotTimeline();
  const r = compilePlan(makePlan([
    {
      op: 'text',
      id: 'heroTitle',
      text: '北京·城市脉搏',
      at: 0.2,
      duration: 2.4,
      position: 'center',
      font: 'SmileySans',
      size: 96,
      weight: 800,
      color: '#ffe600',
      stroke: 4,
      strokeColor: '#000000',
      shadow: 'hard',
      background: 'rgba(0, 0, 0, 0.45)',
      align: 'center',
      letterSpacing: 4,
      in: 'pop',
      inDuration: 0.35,
      loop: 'pulse',
      out: 'fade-out',
      outDuration: 0.3,
      fade: [0.1, 0.1],
    },
    {
      op: 'text',
      id: 'subLine',
      text: 'CBD 航拍夜景',
      at: 3.0,
      duration: 2.0,
      track: 0,
      position: 'lower-third',
      font: 'ZCOOLKuaiLe',
      color: '#ffffff',
      in: 'rise',
      out: 'sink',
    },
  ]), env(before));
  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  const { value: v } = roundTrip(r.after);
  /* Text default track is newTrack: 0 (top layer) */
  assert.equal(v.tracks[0].clips[0].id, 'heroTitle');
  assert.equal(v.tracks[0].clips[1].id, 'subLine');
  const hero = v.tracks[0].clips[0];
  assert.equal(hero.src, BUILTIN_TEXT_SRC);
  assert.equal(hero.at, 0.2);
  assert.deepEqual(hero.time, [0, 2.4]);
  assert.ok(hero.attrs?.['data-props']?.includes('--clip-length'));
  const rootOv = hero.overrides.find((o) => o.at === ':root');
  const textOv = hero.overrides.find((o) => o.at === '.t');
  const ownOv = hero.overrides.find((o) => o.at === undefined);
  assert.equal(textOv.text, '北京·城市脉搏');
  assert.equal(rootOv.style['--clip-length'], '2.4s', 'OpenFilm ops.mjs auto-populated --clip-length');
  assert.match(rootOv.style['--font'], /Smiley Sans/);
  assert.equal(rootOv.style['--color'], '#ffe600');
  assert.equal(rootOv.style['--stroke'], '4px');
  assert.equal(rootOv.style['--in'], 'pop');
  assert.equal(rootOv.style['--in-time'], '0.35s');
  assert.equal(rootOv.style['--loop'], 'pulse');
  assert.equal(rootOv.style['--out'], 'fade-out');
  assert.equal(rootOv.style['--out-time'], '0.3s');
  assert.deepEqual(ownOv.fade, [0.1, 0.1]);

  /* Snapshot reflects text & volumeKeys cleanly */
  const snap = snapshotOf({ projectId: 'p-v2', rev: 'r2', film: v, files: FILES });
  assert.equal(snap.tracks[0].clips[0].kind, 'text');
  assert.equal(snap.tracks[0].clips[0].isText, true);
});

test('op: "text" strictly blocks CSS/URL/script injection and raw keyframes/fields remain banned', () => {
  const injections = [
    { op: 'text', text: '<script>alert(1)</script>', at: 0, duration: 2 },
    { op: 'text', text: '<img src=x onerror=alert(1)>', at: 0, duration: 2 },
    { op: 'text', text: 'javascript:alert(1)', at: 0, duration: 2 },
    { op: 'text', text: 'hi', at: 0, duration: 2, color: 'red; position:fixed' },
    { op: 'text', text: 'hi', at: 0, duration: 2, color: 'url(javascript:alert(1))' },
    { op: 'text', text: 'hi', at: 0, duration: 2, strokeColor: '#fff; }</style><script>alert(1)</script>' },
    { op: 'text', text: 'hi', at: 0, duration: 2, background: 'expression(alert(1))' },
    { op: 'text', text: 'hi', at: 0, duration: 2, shadow: '0 0 8px red; background: url(http://evil)' },
    { op: 'text', text: 'hi', at: 0, duration: 2, font: 'Arial; } body { background: url(http://evil) }' },
    { op: 'text', text: 'hi', at: 0, duration: 2, in: 'pop; background:url(x)' },
    { op: 'text', text: 'hi', at: 0, duration: 2, position: 'center', box: { x: 0, y: 0, w: 400, h: 100 } },
    { op: 'keyframes', set: { evil: '0% { opacity: 0 }' } },
    { op: 'fields', clip: 's1', fields: { onload: 'alert(1)' } },
  ];
  for (const op of injections) {
    const r = compilePlan(makePlan([op]), env(null));
    assert.equal(r.ok, false, `expected injection op to be rejected: ${JSON.stringify(op)}`);
  }
});

test('insert.clip supports volumeKeys and snapshotOf exposes them', () => {
  const r = compilePlan(makePlan([
    { op: 'insert', clip: { id: 'bgm', src: A('assets/bgm.mp3'), time: [0, 10], volumeKeys: [[0, 1], [4, 0.25, 'ease-out'], [8, 1]] }, at: 0 },
  ]), env(null));
  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  const { value: v } = roundTrip(r.after);
  const snap = snapshotOf({ projectId: 'p-v2', rev: 'r2', film: v, files: FILES });
  assert.deepEqual(snap.tracks[0].clips[0].volumeKeys, [[0, 1], [4, 0.25, 'ease-out'], [8, 1]]);
});

/* ── 4. Capabilities Introspection & Sanitized Field-Level MCP Diagnostics ── */

test('get_project_summary exposes complete capabilities and validate_plan returns sanitized field-level errors without leaking paths', async () => {
  const film = twoShotTimeline();
  const readProject = async () => ({
    input: { projectId: 'p-v2', name: 'V2Demo', rev: 'r1', film, files: FILES, fps: 30, hasTextAsset: true, hasWhiteTransition: true },
    applyOps,
  });

  const summary = await callProjectTool(readProject, 'get_project_summary');
  const caps = summary.capabilities;
  assert.ok(caps, 'capabilities must be returned by get_project_summary');
  assert.equal(caps.protocolVersion, 1);
  assert.ok(caps.ops.transition && caps.ops.text);
  for (const f of ['fade', 'volumeKeys', 'reverse', 'box', 'fit', 'style']) {
    assert.ok(caps.clipFields.includes(f), `clipFields must expose ${f}`);
  }
  assert.deepEqual(caps.fit, ['cover', 'contain']);
  assert.ok(caps.transitions.cut.includes('cut-zoom-through'));
  assert.ok(caps.transitions.dip.includes('dip-white'));
  assert.ok(caps.transitions.overlap.includes('move-push-left'));
  assert.equal(caps.text.in.length, 15);
  assert.equal(caps.text.loop.length, 8);
  assert.equal(caps.text.out.length, 8);
  assert.deepEqual(caps.text.in, [...TEXT_IN]);
  assert.deepEqual(caps.text.loop, [...TEXT_LOOP]);
  assert.deepEqual(caps.text.out, [...TEXT_OUT]);
  assert.ok(capabilitiesOf().transitions.defaultDuration === 0.4);

  /* Field-level precise errors via validate_plan */
  const validate = async (ops) => callProjectTool(readProject, 'validate_plan', {
    plan: JSON.stringify(makePlan(ops)),
  });

  const badClipField = await validate([
    { op: 'insert', clip: { id: 'v4', src: A('assets/wide1.mp4'), time: [0, 2], transition: 'dissolve' }, at: 9, track: 0 },
  ]);
  assert.equal(badClipField.ok, false);
  assert.match(badClipField.errors[0], /^ops\[0\]\.clip\.transition: 不支持的字段（允许：.*fit.*fade.*）$/);

  const badTransType = await validate([
    { op: 'transition', from: 's1', to: 's2', type: 'C:\\Users\\Secret\\evil-transition' },
  ]);
  assert.equal(badTransType.ok, false);
  assert.match(badTransType.errors[0], /^ops\[0\]\.type: 不支持的转场类型（允许：.*cut-zoom-through.*move-push-left.*）$/);
  assert.doesNotMatch(JSON.stringify(badTransType), /Secret|C:\\|evil-transition/i);

  const badColor = await validate([
    { op: 'text', text: 'C:\\Users\\Secret\\private.mp4', at: 0, duration: 2, color: 'red; url(C:\\Secret\\x)' },
  ]);
  assert.equal(badColor.ok, false);
  assert.match(badColor.errors[0], /^ops\[0\]\.color: 颜色格式不合法/);
  assert.doesNotMatch(JSON.stringify(badColor), /Secret|C:\\|private\.mp4/i);

  /* Malicious field key containing a local path must never leak into public errors */
  const badKey = await validate([
    { op: 'text', text: 'ok', at: 0, duration: 2, ['C:\\Secret\\Leak']: 123 },
  ]);
  assert.equal(badKey.ok, false);
  assert.doesNotMatch(JSON.stringify(badKey), /Secret|C:\\|Leak/i);

  /* get_timeline exposes text & transition clips safely */
  const built = previewPlan(await readProject(), JSON.stringify(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'dip-white', duration: 0.4 },
    { op: 'text', id: 't1', text: '标题', at: 0, duration: 2 },
  ])));
  assert.equal(built.result.ok, true);
  const timeline = await callProjectTool(async () => ({
    input: { projectId: 'p-v2', name: 'V2Demo', rev: 'r2', film: built.compiled.after, files: FILES, fps: 30 },
    applyOps,
  }), 'get_timeline');
  const allClips = timeline.tracks.flatMap((t) => t.clips ?? []);
  const textClip = allClips.find((c) => c.id === 't1');
  const whiteClip = allClips.find((c) => c.kind === 'transition');
  assert.equal(textClip?.kind, 'text');
  assert.equal(textClip?.src, BUILTIN_TEXT_SRC);
  assert.equal(whiteClip?.src, BUILTIN_WHITE_SRC);
  assert.doesNotMatch(JSON.stringify(timeline), /[a-z]:[\\/]|\\\\/i);
});

test('Astra red-team regressions: missing builtin assets, ripple:false insufficient handle, slow-mo rounding, 64-char id, empty-track drop & rebase undo protection', async () => {
  const { createBridge } = await import('../plugin/web-ai-bridge/core/bridge.mjs');

  /* P0-2: Missing builtin text / white assets must be rejected at validate_plan time */
  const missingText = compilePlan(makePlan([
    { op: 'text', id: 't1', text: '无组件测试', at: 0, duration: 2 },
  ]), { ...env(twoShotTimeline()), hasTextAsset: false });
  assert.equal(missingText.ok, false);
  assert.equal(missingText.errorDetails[0]?.code, 'BUILTIN_ASSET_MISSING');

  const missingWhite = compilePlan(makePlan([
    { op: 'transition', from: 's1', to: 's2', type: 'dip-white', duration: 0.4 },
  ]), { ...env(twoShotTimeline()), hasWhiteTransition: false });
  assert.equal(missingWhite.ok, false);
  assert.equal(missingWhite.errorDetails[0]?.code, 'BUILTIN_ASSET_MISSING');

  /* P0-3: ripple:false with insufficient handle must fail cleanly with INSUFFICIENT_HANDLE instead of leaving a gap */
  const noHandleFilm = {
    stage: { w: 1920, h: 1080 },
    tracks: [{
      clips: [
        { id: 'cA', src: 'assets/wide1.mp4', at: 0, time: [0, 3] },
        { id: 'cB', src: 'assets/wide2.mp4', at: 3, time: [0, 3] },
        { id: 'cC', src: 'assets/wide1.mp4', at: 6, time: [0, 3] },
      ],
    }],
  };
  const noHandle = compilePlan(makePlan([
    { op: 'transition', from: 'cA', to: 'cB', type: 'dissolve', duration: 0.5, ripple: false },
  ]), env(noHandleFilm));
  assert.equal(noHandle.ok, false);
  assert.equal(noHandle.errorDetails[0]?.code, 'INSUFFICIENT_HANDLE');

  /* P1-3: Low-speed clip (speed 0.1) rounding must not cause overlap error */
  const slowFilm = {
    stage: { w: 1920, h: 1080 },
    tracks: [{
      clips: [
        { id: 'vA', src: 'assets/wide1.mp4', at: 0, time: [0, 3] },
        { id: 'vB', src: 'assets/wide2.mp4', at: 3, time: [0, 0.3], speed: 0.1 },
        { id: 'vC', src: 'assets/wide1.mp4', at: 6, time: [0, 3] },
      ],
    }],
  };
  const slowRes = compilePlan(makePlan([
    { op: 'transition', from: 'vA', to: 'vB', type: 'dissolve', duration: 0.504, ripple: true },
  ]), env(slowFilm));
  assert.equal(slowRes.ok, true, `Expected slow-mo dissolve ok, got: ${JSON.stringify(slowRes.errors)}`);
  assert.equal(slowRes.stats.durationBefore, 9);
  assert.ok(slowRes.stats.timelineDelta < 0);

  /* P1-1: Derived clip id from 64-char id stays <= 64 chars */
  const longId = 'a'.repeat(64);
  const longFilm = {
    stage: { w: 1920, h: 1080 },
    tracks: [{
      clips: [
        { id: 'lead', src: 'assets/wide1.mp4', at: 0, time: [0, 3] },
        { id: longId, src: 'assets/wide2.mp4', at: 3, time: [0, 3] },
      ],
    }],
  };
  const longRes = compilePlan(makePlan([
    { op: 'transition', from: 'lead', to: longId, type: 'dissolve', duration: 0.4 },
  ]), env(longFilm));
  assert.equal(longRes.ok, true, `Expected 64-char clip dissolve ok, got: ${JSON.stringify(longRes.errors)}`);
  for (const t of longRes.after.tracks) {
    for (const c of t.clips ?? []) assert.ok(c.id.length <= 64, `Derived id exceeded 64 chars: ${c.id.length}`);
  }

  /* P1-5: Removing sole clip on track 0 before dip-white must place white.html BELOW the video track */
  const topRemoveFilm = {
    stage: { w: 1920, h: 1080 },
    tracks: [
      { clips: [{ id: 'topOnly', src: BUILTIN_TEXT_SRC, at: 0, time: [0, 2] }] },
      { clips: [
        { id: 'v1', src: 'assets/wide1.mp4', at: 0, time: [0, 3] },
        { id: 'v2', src: 'assets/wide2.mp4', at: 3, time: [0, 3] },
      ] },
    ],
  };
  const whiteAfterRemove = compilePlan(makePlan([
    { op: 'remove', clip: 'topOnly' },
    { op: 'transition', from: 'v1', to: 'v2', type: 'dip-white', duration: 0.4 },
  ]), env(topRemoveFilm));
  assert.equal(whiteAfterRemove.ok, true, `Expected remove+dip-white ok, got: ${JSON.stringify(whiteAfterRemove.errors)}`);
  const vTrack = whiteAfterRemove.after.tracks.findIndex((t) => (t.clips ?? []).some((c) => c.id === 'v1'));
  const wTrack = whiteAfterRemove.after.tracks.findIndex((t) => (t.clips ?? []).some((c) => c.src === BUILTIN_WHITE_SRC));
  assert.ok(wTrack > vTrack, `white.html must sit below video track (v=${vTrack}, w=${wTrack})`);

  /* P0-1: Bridge must not record stale pre-rebase undo snapshot when OpenFilm returns rebased:true */
  let diskFilm = twoShotTimeline();
  let diskRev = 'rev-1';
  const bridge = createBridge({
    filmOf: () => ({
      read: async () => ({ value: diskFilm, rev: diskRev, missing: false }),
      write: async (ops) => {
        diskFilm = applyOps(JSON.parse(JSON.stringify(diskFilm)), ops);
        diskRev = 'rev-rebased';
        return { rev: diskRev, value: diskFilm, rebased: true };
      },
    }),
    filesOf: () => FILES,
    applyOps,
  });
  const prepared = await bridge.prepare('p-v2', JSON.stringify(makePlan([
    { op: 'props', edits: [{ clip: 's1', prop: 'volume', value: 0.5 }] },
  ], { rev: 'rev-1' })));
  const applied = await bridge.apply('p-v2', prepared);
  assert.equal(applied.rebased, true);
  assert.equal(bridge.last('p-v2'), null, 'Rebased apply must not register stale undo snapshot');
});

/* ── 5. Arbitrary Code-Driven Motion Graphics (`op: "page"`) ── */

test('op: "page" authors HTML/CSS/SVG/Canvas/WebGL window.film pages + shared modules and mounts them with mix-blend-mode & backdrop-filter', async () => {
  const before = twoShotTimeline();
  const svgCanvasHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; }
  .hud { position: absolute; inset: 0; display: grid; place-items: center; font: 700 84px sans-serif; color: #ffd700; transform: translateY(0px); }
</style>
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" style="position:absolute;inset:0;width:100%;height:100%">
  <circle id="ring" cx="960" cy="540" r="180" fill="none" stroke="#ffd700" stroke-width="6" />
</svg>
<canvas id="fx"></canvas>
<div class="hud" id="label">BEIJING · 万象繁华</div>
<script type="module">
  import { easeOutCubic } from '../shared/motion-math.mjs';
  const ring = document.getElementById('ring');
  const label = document.getElementById('label');
  const canvas = document.getElementById('fx');
  const ctx = canvas.getContext('2d');
  window.film = {
    duration: 3,
    frame(t) {
      const p = easeOutCubic(Math.min(1, Math.max(0, t / 1.2)));
      ring.setAttribute('r', String(120 + p * 160));
      label.style.opacity = String(p);
      label.style.transform = \`scale(\${0.88 + 0.12 * p})\`;
      canvas.width = innerWidth;
      canvas.height = innerHeight;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = \`rgba(255, 215, 100, \${0.25 * (1 - p)})\`;
      ctx.fillRect(0, innerHeight * 0.5 - 2, innerWidth * p, 4);
    }
  };
</script>
</body>
</html>`;

  const opticalFlashHtml = `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:transparent}</style></head>
<body><canvas id="flare"></canvas><script>
const c = document.getElementById('flare'), g = c.getContext('2d');
window.film = {
  frame(t) {
    c.width = innerWidth; c.height = innerHeight;
    const k = Math.sin(Math.min(1, Math.max(0, t / 0.6)) * Math.PI);
    const grad = g.createRadialGradient(c.width/2, c.height/2, 10, c.width/2, c.height/2, c.width*0.6);
    grad.addColorStop(0, \`rgba(255,245,210,\${0.95*k})\`);
    grad.addColorStop(0.4, \`rgba(120,200,255,\${0.45*k})\`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
  }
};
</script></body></html>`;

  const r = compilePlan(makePlan([
    { op: 'page', path: 'shared/motion-math.mjs', content: 'export const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);\n' },
    { op: 'page', id: 'heroMgAsset', path: 'scenes/beijing-hero.html', duration: 3, w: 1920, h: 1080, html: svgCanvasHtml },
    { op: 'page', path: 'mg/optical-flare.html', html: opticalFlashHtml },
    {
      op: 'insert',
      clip: {
        id: 'heroMgClip',
        src: 'heroMgAsset',
        time: [0, 3],
        volume: 0, // models often copy volume:0 onto visual clips — must warn & strip so OpenFilm readFilmFile passes
        size: { w: 1920, h: 1080 },
        fade: [0.2, 0.3],
      },
      at: 0,
      newTrack: 0,
    },
    {
      op: 'insert',
      clip: {
        id: 'flareCut1',
        src: 'mg/optical-flare.html',
        time: [0, 0.6],
        style: 'mix-blend-mode: screen; opacity: 0.95; backdrop-filter: brightness(1.12) contrast(1.05)',
      },
      at: 2.7,
      newTrack: 0,
    },
  ]), env(before));

  assert.equal(r.ok, true, r.ok ? '' : r.errors.join('\n'));
  assert.equal(r.pageWrites.length, 3);
  assert.deepEqual(r.stats.pagesWritten, ['shared/motion-math.mjs', 'scenes/beijing-hero.html', 'mg/optical-flare.html']);
  assert.ok(r.warningCodes.includes('VOLUME_IGNORED_ON_SILENT_KIND'));

  const { value: v, html: serializedFilm } = roundTrip(r.after);
  assert.match(serializedFilm, /<iframe id="flareCut1" src="mg\/optical-flare\.html#t=0,0\.6"/);
  assert.match(serializedFilm, /mix-blend-mode: screen/);
  assert.match(serializedFilm, /<iframe id="heroMgClip" src="scenes\/beijing-hero\.html#t=0,3"/);
  assert.equal(v.tracks[1].clips[0].volume, undefined, 'page clip must not carry invalid volume attribute');

  /* Pure code-only update (zero timeline batches) compiles cleanly for multi-turn MG tweaking */
  const existingAssets = [...ASSETS, { id: assetId('scenes/beijing-hero.html'), path: 'scenes/beijing-hero.html', kind: 'page' }];
  const pureCodeUpdate = compilePlan(makePlan([
    { op: 'page', path: 'scenes/beijing-hero.html', html: svgCanvasHtml.replace('#ffd700', '#00f0ff') },
  ]), { projectId: 'p-v2', rev: 'r2', film: v, assets: existingAssets, applyOps });
  assert.equal(pureCodeUpdate.ok, true, pureCodeUpdate.ok ? '' : pureCodeUpdate.errors.join('\n'));
  assert.equal(pureCodeUpdate.batches.length, 0);
  assert.equal(pureCodeUpdate.pageWrites.length, 1);
  assert.deepEqual(pureCodeUpdate.stats.pagesWritten, ['scenes/beijing-hero.html']);
});

test('op: "page" enforces path boundaries, offline self-containment, window.film.frame protocol, and deletion referential integrity', async () => {
  const validHtml = '<!doctype html><html><body><script>window.film = { frame(t) {} };</script></body></html>';
  const readProject = async () => ({
    input: { projectId: 'p-v2', name: 'V2Demo', rev: 'r1', film: twoShotTimeline(), files: FILES, fps: 30 },
    applyOps,
  });
  const validate = async (ops) => callProjectTool(readProject, 'validate_plan', {
    plan: JSON.stringify(makePlan(ops)),
  });

  /* Forbidden paths */
  const badPaths = [
    '../escape.html',
    'film.html',
    'assets/evil.html',
    '.openfilm/settings.json',
    'saved/openfilm/text-text/text.html',
    'transitions/white.html',
    'shared/not-allowed-here.html',
    'scenes/a/b/c/too-deep.html',
    'scenes/bad.exe',
  ];
  for (const p of badPaths) {
    const res = await validate([{ op: 'page', path: p, content: validHtml }]);
    assert.equal(res.ok, false, `expected path "${p}" to be rejected`);
    assert.match(res.errors[0], /^ops\[0\]\.path: 代码路径须位于/);
  }

  /* External CDN / remote URL blocked (without blocking W3C SVG xmlns tested above) */
  const extUrl = await validate([
    { op: 'page', path: 'scenes/cdn.html', html: '<!doctype html><script src="https://cdn.jsdelivr.net/npm/gsap"></script><script>window.film={frame(t){}};</script>' },
  ]);
  assert.equal(extUrl.ok, false);
  assert.match(extUrl.errors[0], /^ops\[0\]\.html: 工程页面在本地离线渲染/);

  /* Missing window.film / frame(t) blocked before it can stall Studio for 15s */
  const noProtocol = await validate([
    { op: 'page', path: 'scenes/broken.html', html: '<!doctype html><html><body><h1>Static HTML without film protocol</h1></body></html>' },
  ]);
  assert.equal(noProtocol.ok, false);
  assert.match(noProtocol.errors[0], /^ops\[0\]\.html: OpenFilm 页面必须在 <script> 中定义 window\.film/);

  /* Deleting a page while it is still referenced on the timeline is rejected */
  const deleteInUse = compilePlan(makePlan([
    { op: 'page', path: 'scenes/temp.html', html: validHtml },
    { op: 'insert', clip: { id: 'mgTemp', src: 'scenes/temp.html', time: [0, 2] }, at: 0, newTrack: 0 },
    { op: 'page', path: 'scenes/temp.html', delete: true },
  ]), env(twoShotTimeline()));
  assert.equal(deleteInUse.ok, false);
  assert.equal(deleteInUse.errorDetails[0]?.code, 'UNKNOWN_ASSET');
});
