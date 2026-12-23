import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { assertInsideWorkbench, runtimes, WORKBENCH_ROOT } from '../src/config.mjs';
import { startCityCut } from '../src/city-cut.mjs';
import {
  computeFrameCount,
  generateProjectKeyframes,
  normalizeKeyframeOptions,
} from '../src/keyframes.mjs';
import { bindProjectSession, prepareProjectCopy } from '../src/project-copy.mjs';
import { bindProject, callProjectTool } from '../src/mcp-project.mjs';
import { launchBrowser, makeMedia, runLauncher } from './helpers.mjs';

const tempRoot = join(WORKBENCH_ROOT, 'tests', '.tmp');
mkdirSync(tempRoot, { recursive: true });

function probeJson(filePath) {
  const ffprobe = join(runtimes().ffmpegDir, 'ffprobe.exe');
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

  const ws = mkdtempSync(join(tempRoot, 'kf-gen-'));
  const source = join(ws, '多时长音画素材工程');
  const assetsDir = makeMedia(source);
  const ffmpeg = join(runtimes().ffmpegDir, 'ffmpeg.exe');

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
});
