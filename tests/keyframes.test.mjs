import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { assertInsideWorkbench, runtimes, WORKBENCH_ROOT } from '../src/config.mjs';
import { startCityCut } from '../src/city-cut.mjs';
import {
  computeFrameCount,
  generateProjectKeyframes,
  isBuiltinShortAudio,
  normalizeKeyframeOptions,
} from '../src/keyframes.mjs';
import { bindProjectSession, prepareProjectCopy } from '../src/project-copy.mjs';
import { bindProject, callProjectTool } from '../src/mcp-project.mjs';
import { inspectStudio } from '../src/studio.mjs';
import { launchBrowser, makeMedia, runLauncher } from './helpers.mjs';

const tempRoot = join(WORKBENCH_ROOT, 'tests', '.tmp');
mkdirSync(tempRoot, { recursive: true });
const exeSuffix = process.platform === 'win32' ? '.exe' : '';

function probeJson(filePath) {
  const ffprobe = join(runtimes().ffmpegDir, `ffprobe${exeSuffix}`);
  const out = execFileSync(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,width,height',
    '-of', 'json',
    filePath,
  ], { encoding: 'utf8', windowsHide: true });
  return JSON.parse(out);
}

test('adjustable keyframe & audio generator scales frame counts within [minFrames, maxFrames], supports all audio modes, and keeps copy verification clean', { timeout: 60000 }, async (t) => {
  // Unit-check option normalization & clamping
  assert.deepEqual(
    normalizeKeyframeOptions({ minFrames: 20, maxFrames: 8, intervalSec: 2, audioMode: 'waveform_all' }),
    { minFrames: 8, maxFrames: 20, intervalSec: 2, audioMode: 'waveform_all' },
  );
  assert.equal(computeFrameCount(3, { minFrames: 4, maxFrames: 10, intervalSec: 2 }), 4);
  assert.equal(computeFrameCount(16, { minFrames: 4, maxFrames: 10, intervalSec: 2 }), 8);
  assert.equal(computeFrameCount(35, { minFrames: 4, maxFrames: 10, intervalSec: 2 }), 10);
  assert.equal(computeFrameCount(35, { minFrames: 7, maxFrames: 7, intervalSec: 2 }), 7);

  // Builtin short SFX imported by the AI library must be skipped by default,
  // while user audio and library music remain exportable.
  assert.equal(isBuiltinShortAudio({ kind: 'audio', path: 'assets/community-sound-whoosh.m4a' }), true);
  assert.equal(isBuiltinShortAudio({ kind: 'audio', path: 'assets/community-sound-cinematic-impact-boom-87a019.mp3' }), true);
  assert.equal(isBuiltinShortAudio({ kind: 'audio', path: 'assets/library/community-sound-x.m4a' }), true);
  assert.equal(isBuiltinShortAudio({ kind: 'audio', path: 'assets/community-music-city-run.m4a' }), false);
  assert.equal(isBuiltinShortAudio({ kind: 'audio', path: 'assets/music.mp3' }), false);
  assert.equal(isBuiltinShortAudio({ kind: 'video', path: 'assets/community-sound-whoosh.mp4' }), false);

  const ws = mkdtempSync(join(tempRoot, 'kf-gen-'));
  const source = join(ws, '多时长音画素材工程');
  const assetsDir = makeMedia(source);
  const ffmpeg = join(runtimes().ffmpegDir, `ffmpeg${exeSuffix}`);

  // Add a 16s portrait video with sound and a 6s silent video
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=15:duration=16',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=16',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-shortest',
    join(assetsDir, 'long-portrait.mp4'),
  ], { windowsHide: true });

  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y',
    '-i', join(assetsDir, 'clip-b.mp4'),
    '-an', '-c:v', 'copy',
    join(assetsDir, 'silent-view.mp4'),
  ], { windowsHide: true });

  writeFileSync(
    join(source, 'film.html'),
    '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>',
  );

  const copy = prepareProjectCopy(source);
  const copyId = basename(copy.paths.data);
  runLauncher(['start', '--no-open'], { data: copy.paths.data });
  t.after(() => {
    runLauncher(['stop'], { data: copy.paths.data });
    rmSync(assertInsideWorkbench({ data: tempRoot }, ws), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(copy.paths.data, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  const session = await bindProjectSession(copyId, { acceptDesktop: true });
  const read = await bindProject(session.folder, session.paths);
  const sum = await callProjectTool(read, 'get_project_summary');

  // 1) Adaptive [4, 10] frames @ 2s interval + default 'waveform' mode
  const run1 = await generateProjectKeyframes(session, sum.assets, {
    minFrames: 4,
    maxFrames: 10,
    intervalSec: 2,
    audioMode: 'waveform',
  });
  assert.equal(run1.audioCount, 0, 'waveform mode must not emit standalone .mp3 files');
  assert.equal(run1.imageCount, 5, '4 videos + 1 standalone music.mp3 waveform PNG');
  const byAsset1 = new Map(run1.files.map((f) => [f.assetPath, f]));
  assert.equal(byAsset1.get('assets/clip-a.mp4').frames, 4, 'short 5s clip clamps up to minFrames=4');
  assert.equal(byAsset1.get('assets/long-portrait.mp4').frames, 8, '16s clip @ 2s interval scales to 8 frames');
  assert.equal(byAsset1.get('assets/silent-view.mp4').hasWave, false, 'silent video omits waveform strip');
  assert.equal(byAsset1.get('assets/clip-a.mp4').hasWave, true, 'video with sound includes waveform strip');
  assert.ok(byAsset1.has('assets/music.mp3'), 'standalone BGM gets a waveform PNG');

  for (const f of run1.files) {
    const info = probeJson(join(run1.outDir, f.name));
    const v = info.streams.find((s) => s.codec_type === 'video');
    assert.ok(v.width >= 300 && v.height >= 200, `${f.name} must be a valid contact-sheet PNG`);
  }

  // 2) Fixed odd count (7 frames -> 3x3 padded grid) + 'waveform_all' (extracts every video voice + BGM as .mp3)
  const run2 = await generateProjectKeyframes(session, sum.assets, {
    minFrames: 7,
    maxFrames: 7,
    intervalSec: 2.5,
    audioMode: 'waveform_all',
  });
  const videoSheets2 = run2.files.filter((f) => f.kind === 'image' && f.frames);
  assert.ok(videoSheets2.every((f) => f.frames === 7), 'fixed min=max=7 must render 7 frames for every video');
  const mp3Files2 = run2.files.filter((f) => f.kind === 'audio');
  assert.equal(mp3Files2.length, 4, '3 videos with sound + 1 BGM music.m4a must produce 4 .mp3 files');
  for (const f of mp3Files2) {
    const info = probeJson(join(run2.outDir, f.name));
    const a = info.streams.find((s) => s.codec_type === 'audio');
    assert.equal(a?.codec_name, 'mp3');
  }
  assert.equal(readdirSync(run2.outDir).length, run2.files.length, 'directory must contain only current run media files');

  // 3) 'audio_only' mode skips video sheets and exports audio + BGM waveform only
  const run3 = await generateProjectKeyframes(session, sum.assets, {
    minFrames: 6,
    maxFrames: 12,
    audioMode: 'audio_only',
  });
  assert.equal(run3.totalFrames, 0);
  assert.equal(run3.audioCount, 4);
  assert.equal(run3.imageCount, 1, 'only standalone BGM waveform image in audio_only mode');

  // `.openfilm/keyframes/` must never trip copy integrity checks
  session.verifyInputs();
  session.acceptDesktopChanges();
});

test('project-assistant UI adjusts min/max frames and audio mode, exports keyframes, opens folder, and prepares clean Gemini attachment note', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tempRoot, 'kf-ui-'));
  const source = join(root, '界面调参抽帧工程');
  makeMedia(source);
  writeFileSync(
    join(source, 'film.html'),
    '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>',
  );

  const openedDirs = [];
  let context;
  let copyDataDir;
  const picker = await startCityCut(0, {
    project: source,
    autoApply: true,
    worker: () => new EventEmitter(),
    openFolder: (dir) => {
      openedDirs.push(dir);
      return { ok: true, skipped: false };
    },
  });
  t.after(async () => {
    await context?.close();
    await picker.close();
    if (copyDataDir) rmSync(copyDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  const pickerHtml = await (await fetch(picker.url)).text();
  const pickerKey = pickerHtml.match(/name="local-key" content="(\w+)"/)[1];
  const { folder: copyFolder } = await (await fetch(picker.url + '/status', { headers: { 'x-local-key': pickerKey } })).json();
  copyDataDir = dirname(dirname(copyFolder));

  ({ context } = await launchBrowser(join(root, 'browser')));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(picker.assistantUrl);

  await page.locator('#keyframeBox').waitFor();
  assert.equal(await page.locator('#kfOpts').isVisible(), false);

  // Open adjustable settings panel and adjust minFrames, maxFrames, intervalSec, audioMode
  await page.locator('#toggleKfOpts').click();
  assert.equal(await page.locator('#kfOpts').isVisible(), true);

  await page.locator('#kfMinFrames').fill('5');
  await page.locator('#kfMaxFrames').fill('9');
  await page.locator('#kfInterval').fill('2');
  await page.locator('#kfAudio').selectOption('waveform_bgm');
  await page.locator('#kfSummary').filter({ hasText: '5～9 帧（每 2s 1帧） · 波形 + 导出音乐(.mp3)' }).waitFor();

  // Trigger export and wait for completion
  await page.locator('#exportKeyframes').click();
  await page.locator('#kfStatus.good').filter({ hasText: '已生成 3 张拼图/波形图（共 10 帧）、1 个音频 (.mp3)' }).waitFor();

  const expectedDir = join(copyFolder, '.openfilm', 'keyframes');
  assert.deepEqual(openedDirs, [expectedDir], 'must auto-open keyframes folder upon completion');
  assert.equal(existsSync(expectedDir), true);
  assert.equal(await page.locator('#kfPathValue').inputValue(), expectedDir);

  // Clicking "打开文件夹" triggers folder opener again
  await page.locator('#openKeyframesDir').click();
  await page.waitForTimeout(300);
  assert.equal(openedDirs.length, 2);

  // Attachment note prepared for Gemini must reference relative `assets/...` paths and never leak local Windows drive paths
  const note = await page.locator('#kfNoteValue').inputValue();
  assert.match(note, /assets\/clip-a\.mp4/);
  assert.match(note, /assets\/music\.mp3/);
  assert.doesNotMatch(note, /[a-z]:[\\/]/i, 'Gemini attachment prompt note must not leak local filesystem drive paths');

  // Inline keyframe errors must stay directly below the export button across
  // polls (even when an older successful output exists) and recover on retry.
  const idFile = join(copyFolder, '.openfilm', 'id');
  const originalId = readFileSync(idFile, 'utf8');
  writeFileSync(idFile, 'tampered-id');
  await page.locator('#exportKeyframes').click();
  await page.locator('#kfStatus.warn').filter({ hasText: '工程尚未登记或工程 ID 无效' }).waitFor();
  assert.equal(await page.locator('#error').isVisible(), false, 'keyframe errors must not jump to top-of-page #error');
  const btnBox = await page.locator('#exportKeyframes').boundingBox();
  const statusBox = await page.locator('#kfStatus').boundingBox();
  assert.ok(btnBox && statusBox && statusBox.y >= btnBox.y + btnBox.height, 'keyframe error must render below the export button');
  await page.waitForTimeout(1600);
  assert.equal(await page.locator('#kfStatus').getAttribute('class'), 'kf-status warn');
  assert.match(await page.locator('#kfStatus').textContent(), /工程尚未登记或工程 ID 无效/);

  writeFileSync(idFile, originalId);
  const opensBeforeRetry = openedDirs.length;
  await page.locator('#exportKeyframes').click();
  await page.locator('#kfStatus.good').filter({ hasText: '已生成' }).waitFor();
  assert.equal(await page.locator('#error').isVisible(), false);
  assert.equal(openedDirs.length, opensBeforeRetry + 1, 'retry after restoring project identity must export and open folder again');
});

async function setupKeyframeReloadCase(t, name, { autoApply, stopStudio }) {
  const ws = mkdtempSync(join(tempRoot, 'kf-reload-'));
  const source = join(ws, name);
  makeMedia(source);
  writeFileSync(
    join(source, 'film.html'),
    '<!doctype html><html><head><meta name="viewport" content="width=1920, height=1080"></head><body></body></html>',
  );

  const openedDirs = [];
  let copyDataDir;
  let connection;
  const picker = await startCityCut(0, {
    project: source,
    autoApply,
    worker: () => (connection = new EventEmitter()),
    openFolder: (dir) => {
      openedDirs.push(dir);
      return { ok: true, skipped: false };
    },
  });
  t.after(async () => {
    connection?.emit('close');
    await picker.close();
    if (copyDataDir) rmSync(copyDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    rmSync(assertInsideWorkbench({ data: tempRoot }, ws), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  const assistantUrl = picker.assistantUrl;
  const assistantHtml = await (await fetch(assistantUrl)).text();
  const assistantKey = assistantHtml.match(/name="local-key" content="(\w+)"/)[1];
  const pickerHtml = await (await fetch(picker.url)).text();
  const pickerKey = pickerHtml.match(/name="local-key" content="(\w+)"/)[1];
  const pickerStatus = await (await fetch(picker.url + '/status', { headers: { 'x-local-key': pickerKey } })).json();
  copyDataDir = dirname(dirname(pickerStatus.folder));
  const copyId = basename(copyDataDir);
  const headers = { 'x-local-key': assistantKey, 'content-type': 'application/json', origin: assistantUrl };
  const status = async () => (await fetch(assistantUrl + '/status', { headers })).json();
  async function connect() {
    const { run } = await status();
    const response = await fetch(assistantUrl + '/control', {
      method: 'POST', headers, body: JSON.stringify({ action: 'connect', run, value: { autoApply } }),
    });
    assert.equal(response.status, 200, JSON.stringify(await response.json()));
  }
  function finishConnection() {
    connection.emit('message', { type: 'review', stage: 'applied' });
    connection.emit('message', { type: 'status', phase: 'closed' });
    connection.emit('close');
    connection = undefined;
  }
  if (autoApply) await connect();

  // Simulate the child MCP worker importing builtin short SFX into the copy
  // after the parent controller started (updates inputs.json on disk).
  const child = await bindProjectSession(copyId, { acceptDesktop: true });
  const sfxSource = join(child.folder, 'assets', 'music.mp3');
  await child.applyLibraryImports([
    { destPath: 'assets/community-sound-whoosh.m4a', itemId: 'sound/whoosh' },
    { destPath: 'assets/community-sound-hit.m4a', itemId: 'sound/hit' },
  ], async () => sfxSource);
  assert.equal(existsSync(join(child.folder, 'assets', 'community-sound-whoosh.m4a')), true);
  if (stopStudio) {
    runLauncher(['stop'], { data: child.paths.data });
    assert.equal((await inspectStudio(child.paths)).running, false);
  }
  if (autoApply) {
    finishConnection();
    assert.equal((await status()).canReconnect, true);
    await connect();
    finishConnection();
  }

  const res = await fetch(assistantUrl + '/control', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'exportKeyframes',
      value: { minFrames: 4, maxFrames: 6, intervalSec: 2.5, audioMode: 'waveform_bgm' },
    }),
  });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));

  let state;
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    state = await status();
    if (!state.keyframes.running && (state.keyframes.files.length > 0 || state.keyframes.error)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { state, child, openedDirs };
}

test('project-assistant keyframe export reloads child-imported library audio, works after isolated Studio stops, and skips builtin short SFX', { timeout: 60000 }, async (t) => {
  const { state, child, openedDirs } = await setupKeyframeReloadCase(t, '桌面独占模式抽帧工程', { autoApply: true, stopStudio: true });
  assert.equal(state.keyframes.error, '');
  assert.equal(state.keyframes.files.some((f) => /community-sound/i.test(f.name)), false, 'builtin short SFX must not produce waveforms or mp3s');
  assert.doesNotMatch(state.keyframes.note, /community-sound/i);
  assert.match(state.keyframes.note, /assets\/music\.mp3/);
  assert.ok(state.keyframes.files.length >= 4, 'must export video sheets, user BGM waveform, and BGM mp3');
  assert.deepEqual(openedDirs, [join(child.folder, '.openfilm', 'keyframes')]);
});

test('project-assistant keyframe export reloads child-imported library audio in review mode (autoApply off)', { timeout: 60000 }, async (t) => {
  const { state, child, openedDirs } = await setupKeyframeReloadCase(t, '审阅模式抽帧工程', { autoApply: false, stopStudio: false });
  assert.equal(state.keyframes.error, '');
  assert.equal(state.keyframes.files.some((f) => /community-sound/i.test(f.name)), false, 'builtin short SFX must not produce waveforms or mp3s');
  assert.doesNotMatch(state.keyframes.note, /community-sound/i);
  assert.match(state.keyframes.note, /assets\/music\.mp3/);
  assert.ok(state.keyframes.files.length >= 4, 'must export video sheets, user BGM waveform, and BGM mp3');
  assert.deepEqual(openedDirs, [join(child.folder, '.openfilm', 'keyframes')]);
});

test('packs >10 exported PNG sheets into <=10 attachments with vstack and preserves frame/asset mapping in the note', { timeout: 90000 }, async (t) => {
  const root = mkdtempSync(join(tempRoot, 'kf-pack-'));
  const source = join(root, '多视频打包工程');
  const assetsDir = makeMedia(source);
  t.after(() => {
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  // 12 short videos -> 12 contact-sheet PNGs before packing (default maxAttachments = 10).
  const videoAssets = [];
  for (let i = 1; i <= 12; i++) {
    const rel = `assets/v${String(i).padStart(2, '0')}.mp4`;
    copyFileSync(join(assetsDir, 'clip-a.mp4'), join(source, rel));
    videoAssets.push({ kind: 'video', path: rel });
  }

  const res = await generateProjectKeyframes({ folder: source }, videoAssets, {
    minFrames: 1,
    maxFrames: 1,
    intervalSec: 2.5,
    audioMode: 'none',
  });

  assert.equal(res.maxAttachments, 10);
  assert.equal(res.options.maxAttachments, 10);
  assert.equal(res.files.length, 10, 'must cap exported attachments at default 10');
  assert.equal(res.imageCount, 10);
  assert.equal(res.audioCount, 0);
  assert.equal(res.totalFrames, 12, 'all 12 frames must remain inside the packed sheets');
  assert.equal(res.packed, true);
  assert.equal(res.packedCount, 2, '12 sheets across 10 slots -> 2 vstack-packed sheets');
  assert.equal(res.droppedCount, 0);

  const dirNames = readdirSync(res.outDir).sort();
  assert.deepEqual(dirNames, res.files.map((f) => f.name).sort(), 'folder must contain only the final attachments');
  assert.ok(dirNames.every((name) => name.endsWith('.png') || name.endsWith('.mp3')), 'output stays PNG/MP3 only');

  const packedFiles = res.files.filter((f) => f.packed);
  assert.equal(packedFiles.length, 2);
  for (const packed of packedFiles) {
    assert.match(packed.name, /^packed-\d{2}\.png$/);
    assert.equal(packed.sources.length, 2);
    assert.equal(packed.frames, 2, 'packed entry exposes summed frame count');
    const info = probeJson(join(res.outDir, packed.name));
    const v = info.streams.find((s) => s.codec_type === 'video');
    assert.equal(v.codec_name, 'png');
    assert.ok(v.width >= 700 && v.height >= 800, 'packed PNG stacks two contact sheets vertically');
    assert.ok(res.note.includes(packed.name), 'note references packed file');
    for (const src of packed.sources) {
      assert.ok(src.name && src.assetPath.startsWith('assets/'));
      assert.ok(res.note.includes(src.name), 'note maps packed sheet back to original sheet name');
      assert.ok(res.note.includes(src.assetPath), 'note maps packed sheet back to source asset path');
      assert.equal(existsSync(join(res.outDir, src.name)), false, 'pre-merge sheet must be removed from final folder');
    }
  }
  const singles = res.files.filter((f) => !f.packed);
  assert.equal(singles.length, 8);
  for (const single of singles) {
    assert.equal(single.frames, 1);
    assert.equal(existsSync(join(res.outDir, single.name)), true);
  }
  assert.match(res.note, /最多 10 个附件/);
  assert.match(res.note, /合并拼图/);
  assert.match(res.note, /vstack/);
  assert.doesNotMatch(res.note, /[a-z]:[\\/]/i);

  // Small runs keep the original shape and do not mention packing.
  const small = await generateProjectKeyframes({ folder: source }, [videoAssets[0]], {
    minFrames: 1,
    maxFrames: 1,
    audioMode: 'none',
  });
  assert.equal(small.files.length, 1);
  assert.equal(small.maxAttachments, 10);
  assert.equal(small.packed, false);
  assert.equal(small.packedCount, 0);
  assert.equal(small.droppedCount, 0);
  assert.equal(small.imageCount, 1);
  assert.equal(small.totalFrames, 1);
  assert.equal(readdirSync(small.outDir).length, small.files.length);
  assert.doesNotMatch(small.note, /附件限制|合并拼图/);
});

test('reserves attachment slots for .mp3 audio first and deterministically trims overflow with a note explanation', { timeout: 90000 }, async (t) => {
  const root = mkdtempSync(join(tempRoot, 'kf-pack-audio-'));
  const source = join(root, '音频超限工程');
  const assetsDir = makeMedia(source);
  const ffmpeg = join(runtimes().ffmpegDir, `ffmpeg${exeSuffix}`);
  t.after(() => {
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1',
    '-c:a', 'libmp3lame',
    join(assetsDir, 'short-tone.mp3'),
  ], { windowsHide: true });

  const assets = [];
  copyFileSync(join(assetsDir, 'clip-a.mp4'), join(source, 'assets', 'v01.mp4'));
  assets.push({ kind: 'video', path: 'assets/v01.mp4' });
  for (let i = 1; i <= 10; i++) {
    const rel = `assets/bgm-${String(i).padStart(2, '0')}.mp3`;
    copyFileSync(join(assetsDir, 'short-tone.mp3'), join(source, rel));
    assets.push({ kind: 'audio', path: rel });
  }

  // waveform_all: 1 video sheet + 1 video mp3 + 10 audio waveforms + 10 BGM mp3 = 22 raw files, 11 of them audio.
  const res = await generateProjectKeyframes({ folder: source }, assets, {
    minFrames: 1,
    maxFrames: 1,
    intervalSec: 2.5,
    audioMode: 'waveform_all',
  });

  assert.equal(res.files.length, 10);
  assert.equal(res.audioCount, 10);
  assert.equal(res.imageCount, 0, 'all 10 attachment slots are reserved for .mp3 audio');
  assert.equal(res.totalFrames, 0);
  assert.equal(res.packed, true);
  assert.equal(res.packedCount, 0);
  assert.equal(res.droppedCount, 12, '1 audio + 11 images exceed the 10-attachment limit');

  const names = res.files.map((f) => f.name);
  assert.ok(res.files.every((f) => f.kind === 'audio' && f.name.endsWith('.mp3')));
  assert.ok(names.includes('01-v01-原声.mp3'), 'video voice mp3 is kept first');
  assert.ok(names.includes('BGM01-bgm-01.mp3'));
  assert.ok(names.includes('BGM09-bgm-09.mp3'));
  assert.equal(names.includes('BGM10-bgm-10.mp3'), false, '11th audio in export order is deterministically dropped');
  assert.deepEqual(readdirSync(res.outDir).sort(), names.slice().sort());
  for (const f of res.files) {
    const info = probeJson(join(res.outDir, f.name));
    assert.equal(info.streams.find((s) => s.codec_type === 'audio')?.codec_name, 'mp3');
  }
  assert.match(res.note, /最多 10 个附件/);
  assert.match(res.note, /未导出/);
  assert.match(res.note, /BGM10-bgm-10\.mp3/, 'note explains which audio was dropped');
  assert.match(res.note, /01-v01\.png/, 'note explains images were dropped because audio took every slot');
  assert.match(res.note, /BGM01-bgm-01\.mp3/);
  assert.doesNotMatch(res.note, /[a-z]:[\\/]/i);
});

test('packs mixed-size PNG sheets with vstack into the remaining slots after reserving audio', { timeout: 90000 }, async (t) => {
  const root = mkdtempSync(join(tempRoot, 'kf-pack-mixed-'));
  const source = join(root, '混合打包工程');
  const assetsDir = makeMedia(source);
  const ffmpeg = join(runtimes().ffmpegDir, `ffmpeg${exeSuffix}`);
  t.after(() => {
    rmSync(assertInsideWorkbench({ data: tempRoot }, root), { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });

  // One portrait video with sound plus three landscape videos; one audio tone copied twice.
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=10:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', '-shortest',
    join(source, 'assets', 'v01-portrait.mp4'),
  ], { windowsHide: true });
  for (let i = 2; i <= 4; i++) {
    copyFileSync(join(assetsDir, 'clip-a.mp4'), join(source, 'assets', `v${String(i).padStart(2, '0')}.mp4`));
  }
  execFileSync(ffmpeg, [
    '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1',
    '-c:a', 'libmp3lame',
    join(source, 'assets', 'a01.mp3'),
  ], { windowsHide: true });
  copyFileSync(join(source, 'assets', 'a01.mp3'), join(source, 'assets', 'a02.mp3'));

  const assets = [
    { kind: 'video', path: 'assets/v01-portrait.mp4' },
    { kind: 'video', path: 'assets/v02.mp4' },
    { kind: 'video', path: 'assets/v03.mp4' },
    { kind: 'video', path: 'assets/v04.mp4' },
    { kind: 'audio', path: 'assets/a01.mp3' },
    { kind: 'audio', path: 'assets/a02.mp3' },
  ];

  // waveform_bgm with maxAttachments=4: 4 video sheets + 2 audio waveforms = 6 PNGs, 2 BGM mp3 = 8 raw files.
  const res = await generateProjectKeyframes({ folder: source }, assets, {
    minFrames: 1,
    maxFrames: 1,
    intervalSec: 2.5,
    audioMode: 'waveform_bgm',
    maxAttachments: 4,
  });

  assert.equal(res.maxAttachments, 4);
  assert.equal(res.options.maxAttachments, 4);
  assert.equal(res.files.length, 4, 'total files must respect maxAttachments');
  assert.equal(res.audioCount, 2, 'both .mp3 slots are reserved first');
  assert.equal(res.imageCount, 2, 'remaining 2 slots hold vstack-merged PNG sheets');
  assert.equal(res.totalFrames, 4, 'all 4 video frames are preserved');
  assert.equal(res.packed, true);
  assert.equal(res.packedCount, 2);
  assert.equal(res.droppedCount, 0);
  assert.deepEqual(readdirSync(res.outDir).sort(), res.files.map((f) => f.name).sort());
  assert.ok(res.files.every((f) => f.name.endsWith('.png') || f.name.endsWith('.mp3')));

  const packed = res.files.filter((f) => f.packed).sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(packed.length, 2);
  assert.equal(packed[0].sources.length, 3);
  assert.equal(packed[0].frames, 3);
  assert.equal(packed[0].sources[0].assetPath, 'assets/v01-portrait.mp4');
  assert.equal(packed[1].sources.length, 3);
  assert.equal(packed[1].frames, 1);
  assert.ok(packed[1].sources.some((s) => s.assetPath === 'assets/a01.mp3'));
  assert.ok(packed[1].sources.some((s) => s.assetPath === 'assets/a02.mp3'));

  // Group 1 mixes a 418px-wide portrait sheet with 732px landscape sheets -> common width 732.
  const info1 = probeJson(join(res.outDir, packed[0].name));
  const v1 = info1.streams.find((s) => s.codec_type === 'video');
  assert.equal(v1.codec_name, 'png');
  assert.equal(v1.width, 732, 'mixed-width sheets are scaled to the group max width');
  assert.ok(v1.height > 1200, 'three sheets are stacked vertically');

  // Group 2 mixes a 732px video sheet with 1440px standalone audio waveforms -> common width 1440.
  const info2 = probeJson(join(res.outDir, packed[1].name));
  const v2 = info2.streams.find((s) => s.codec_type === 'video');
  assert.equal(v2.codec_name, 'png');
  assert.equal(v2.width, 1440, 'standalone waveform width becomes the common width');
  assert.ok(v2.height > 1000, 'three sheets are stacked vertically');

  for (const packedFile of packed) {
    assert.ok(res.note.includes(packedFile.name));
    for (const src of packedFile.sources) {
      assert.ok(res.note.includes(src.name), 'note lists original sheet name inside packed file');
      assert.ok(res.note.includes(src.assetPath), 'note lists source asset inside packed file');
      assert.equal(existsSync(join(res.outDir, src.name)), false, 'pre-merge PNG removed from folder');
    }
  }
  assert.match(res.note, /最多 4 个附件/);
  assert.match(res.note, /合并拼图/);
  assert.match(res.note, /vstack/);
  assert.match(res.note, /assets\/a01\.mp3/);
  assert.match(res.note, /assets\/a02\.mp3/);
  assert.doesNotMatch(res.note, /[a-z]:[\\/]/i);
});
