import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { assertInsideWorkbench, OPENFILM_DIR, runtimes } from './config.mjs';
import { projectMedia } from './media-links.mjs';

const run = promisify(execFile);
const mediaInputOptions = [
  '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mp3,wav,flac,ogg,aac,mpeg,mpegts,asf,flv,aiff',
];

export const AUDIO_MODES = Object.freeze([
  'waveform',
  'waveform_bgm',
  'waveform_all',
  'audio_only',
  'none',
]);

export const DEFAULT_KEYFRAME_OPTIONS = Object.freeze({
  minFrames: 6,
  maxFrames: 12,
  intervalSec: 2.5,
  audioMode: 'waveform',
  maxAttachments: 10,
});

export const DEFAULT_MAX_ATTACHMENTS = DEFAULT_KEYFRAME_OPTIONS.maxAttachments;

// Audio imported by OpenFilm's built-in short-SFX library is useful on the
// timeline, but exporting one waveform/MP3 per effect quickly overwhelms the
// attachment folder. Keep these effects out of the default keyframe pass.
const BUILTIN_SHORT_AUDIO_RE = /^assets\/(?:library\/)?community-sound-[^/]+\.(?:mp3|m4a|wav|ogg|flac|aac)$/i;
export const isBuiltinShortAudio = (asset) =>
  asset?.kind === 'audio' && typeof asset.path === 'string' && BUILTIN_SHORT_AUDIO_RE.test(asset.path);

export function normalizeKeyframeOptions(raw = {}) {
  const clampInt = (val, fallback, lo, hi) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, Math.round(n)));
  };
  const clampNum = (val, fallback, lo, hi) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, Math.round(n * 100) / 100));
  };
  let minFrames = clampInt(raw?.minFrames, DEFAULT_KEYFRAME_OPTIONS.minFrames, 1, 36);
  let maxFrames = clampInt(raw?.maxFrames, DEFAULT_KEYFRAME_OPTIONS.maxFrames, 1, 36);
  if (minFrames > maxFrames) [minFrames, maxFrames] = [maxFrames, minFrames];
  const intervalSec = clampNum(raw?.intervalSec, DEFAULT_KEYFRAME_OPTIONS.intervalSec, 0.5, 30);
  const audioMode = AUDIO_MODES.includes(raw?.audioMode) ? raw.audioMode : DEFAULT_KEYFRAME_OPTIONS.audioMode;
  return { minFrames, maxFrames, intervalSec, audioMode };
}

function normalizeMaxAttachments(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_MAX_ATTACHMENTS;
  return Math.min(50, Math.max(1, Math.round(n)));
}

export function computeFrameCount(durationSec, { minFrames, maxFrames, intervalSec }) {
  if (minFrames === maxFrames) return minFrames;
  const dur = Number(durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return minFrames;
  const target = Math.max(1, Math.round(dur / intervalSec));
  return Math.min(maxFrames, Math.max(minFrames, target));
}

export function computeSampleTimes(durationSec, videoStreamSec, fps, count) {
  const dur = Math.max(0, Number(durationSec) || 0);
  const vdur = Math.max(0, Number(videoStreamSec) || 0) || dur;
  const tailMargin = Math.max(0.1, fps && fps > 0 ? 2.5 / fps : 0.1);
  const lastFrame = Math.max(0, Math.min(dur, vdur) - tailMargin);
  const n = Math.max(1, Math.round(count));
  if (n === 1 || lastFrame <= 0) return [0];
  return Array.from({ length: n }, (_, i) => Math.round(((lastFrame * i) / (n - 1)) * 1000) / 1000);
}

function findOverlayFont() {
  const sysRoot = process.env.SystemRoot || 'C:/Windows';
  const candidates = process.platform === 'darwin'
    ? [
      '/System/Library/Fonts/Menlo.ttc',
      '/System/Library/Fonts/SFNSMono.ttf',
      '/System/Library/Fonts/Helvetica.ttc',
      '/System/Library/Fonts/Supplemental/Arial.ttf',
      join(OPENFILM_DIR, 'library', 'text', 'text', 'files', 'fonts', 'ZCOOLKuaiLe.ttf'),
    ]
    : [
      join(sysRoot, 'Fonts', 'consolab.ttf'),
      join(sysRoot, 'Fonts', 'consola.ttf'),
      join(sysRoot, 'Fonts', 'segoeuib.ttf'),
      join(sysRoot, 'Fonts', 'segoeui.ttf'),
      join(sysRoot, 'Fonts', 'arial.ttf'),
      join(OPENFILM_DIR, 'library', 'text', 'text', 'files', 'fonts', 'ZCOOLKuaiLe.ttf'),
    ];
  return candidates.find((file) => existsSync(file)) ?? null;
}

const escapeFilterValue = (value) => value.replace(/\\/g, '/').replace(/([:'\\])/g, '\\$1');
const fmtSec = (sec) => `${(Math.round(sec * 10) / 10).toFixed(1)}s`;

function sanitizeStem(filePath, maxLen = 36) {
  const raw = basename(filePath, extname(filePath));
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  if (!cleaned) return 'media';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

function parseRate(v) {
  const [a, b] = String(v ?? '').split('/').map(Number);
  const r = b ? a / b : a;
  return Number.isFinite(r) && r > 0 && r <= 240 ? r : null;
}

async function probeMedia(ffprobeBin, fullPath, signal) {
  const { stdout } = await run(ffprobeBin, [
    '-v', 'error', ...mediaInputOptions,
    '-show_entries', 'format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,duration:stream_disposition=attached_pic',
    '-of', 'json',
    fullPath,
  ], { signal, windowsHide: true, timeout: 10_000, maxBuffer: 512 * 1024 });
  const info = JSON.parse(stdout);
  const streams = Array.isArray(info?.streams) ? info.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) ?? null;
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const formatDur = Number(info?.format?.duration ?? 0) || 0;
  const videoDur = Number(vStream?.duration ?? 0) || formatDur;
  const dur = Math.max(formatDur, videoDur);
  const fps = vStream ? (parseRate(vStream.avg_frame_rate) ?? parseRate(vStream.r_frame_rate)) : null;
  const w = Number(vStream?.width ?? 0) || 1920;
  const h = Number(vStream?.height ?? 0) || 1080;
  return { hasVideo: Boolean(vStream), hasAudio, dur, videoDur, fps, w, h };
}

function gridLayoutFor(count, w, h) {
  const cols = count === 1 ? 1
    : count <= 4 ? 2
    : count <= 9 ? 3
    : count <= 20 ? 4
    : count <= 25 ? 5
    : 6;
  const rows = Math.ceil(count / cols);
  const longEdge = count === 1 ? 720
    : count <= 4 ? 480
    : count <= 9 ? 440
    : count <= 20 ? 400
    : count <= 25 ? 340
    : 300;
  const portrait = h > w;
  const aspect = w > 0 && h > 0 ? w / h : 16 / 9;
  let cellW;
  let cellH;
  if (portrait) {
    cellH = longEdge;
    cellW = Math.max(120, Math.round(cellH * Math.min(1, Math.max(0.45, aspect))));
  } else {
    cellW = longEdge;
    cellH = Math.max(120, Math.round(cellW / Math.min(2.6, Math.max(1, aspect))));
  }
  // Keep even pixel dimensions for clean image scaling/stacking
  if (cellW % 2) cellW += 1;
  if (cellH % 2) cellH += 1;
  return { cols, rows, cellW, cellH, gap: 6, pad: 6 };
}

function buildVideoSheetFilter({ times, dur, layout, fontFile, withWaveform, audioInputIndex }) {
  const { cols, rows, cellW, cellH, gap, pad } = layout;
  const escapedFont = fontFile ? escapeFilterValue(fontFile) : null;
  const fontSize = cellW >= 400 ? 18 : cellW >= 320 ? 15 : 13;
  const parts = [];

  times.forEach((sec, i) => {
    const label = `#${i + 1}  ${fmtSec(sec)}`;
    const overlay = escapedFont
      ? `,drawtext=fontfile='${escapedFont}':expansion=none:text='${escapeFilterValue(label)}':x=8:y=8:fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.72:boxborderw=5`
      : '';
    parts.push(
      `[${i}:V:0]trim=end_frame=1,scale=${cellW}:${cellH}:force_original_aspect_ratio=decrease,` +
      `pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=0x0b0f19,setsar=1,format=rgb24,setpts=PTS-STARTPTS${overlay}[c${i}]`,
    );
  });

  const innerW = cols * cellW + (cols - 1) * gap;
  const innerH = rows * cellH + (rows - 1) * gap;
  const sheetW = innerW + pad * 2;
  const totalSlots = cols * rows;

  if (totalSlots === 1) {
    parts.push(`[c0]pad=${sheetW}:${innerH + pad * 2}:${pad}:${pad}:color=0x111622[grid]`);
  } else {
    // Fill any trailing empty slots in the last row with solid dark tiles so xstack always forms a clean rectangle
    for (let k = times.length; k < totalSlots; k++) {
      parts.push(`color=c=0x161c2a:s=${cellW}x${cellH}:d=1,format=rgb24[c${k}]`);
    }
    const inputs = Array.from({ length: totalSlots }, (_, k) => `[c${k}]`).join('');
    const coords = Array.from({ length: totalSlots }, (_, k) => {
      const col = k % cols;
      const row = Math.floor(k / cols);
      return `${col * (cellW + gap)}_${row * (cellH + gap)}`;
    }).join('|');
    parts.push(
      `${inputs}xstack=inputs=${totalSlots}:layout=${coords}:fill=0x111622,` +
      `pad=${sheetW}:${innerH + pad * 2}:${pad}:${pad}:color=0x111622[grid]`,
    );
  }

  if (!withWaveform) {
    parts.push('[grid]null[out]');
    return parts.join(';');
  }

  const waveH = 88;
  const waveInnerW = Math.max(64, sheetW - pad * 2);
  const wavePlotH = waveH - 24;
  const span = Math.max(0.01, dur);
  const ticks = times.map((sec) => {
    const x = pad + Math.min(waveInnerW - 1, Math.max(0, Math.round((sec / span) * waveInnerW)));
    return `drawbox=x=${x}:y=4:w=1:h=${wavePlotH}:color=white@0.28:t=fill`;
  });
  const textOverlays = [];
  if (escapedFont) {
    textOverlays.push(
      `drawtext=fontfile='${escapedFont}':expansion=none:text='0.0s':x=${pad + 4}:y=${waveH - 18}:fontsize=13:fontcolor=0x9fb0c7`,
      `drawtext=fontfile='${escapedFont}':expansion=none:text='AUDIO WAVEFORM':x=(w-text_w)/2:y=${waveH - 18}:fontsize=13:fontcolor=0xff9d66`,
      `drawtext=fontfile='${escapedFont}':expansion=none:text='${escapeFilterValue(fmtSec(dur))}':x=w-text_w-${pad + 4}:y=${waveH - 18}:fontsize=13:fontcolor=0x9fb0c7`,
    );
  }
  const waveDecor = [...ticks, ...textOverlays].join(',');
  parts.push(
    `color=c=0x0b0f19:s=${sheetW}x${waveH}:d=1,format=rgba[wbg]`,
    `[${audioInputIndex}:a:0]aformat=channel_layouts=mono,showwavespic=s=${waveInnerW}x${wavePlotH}:colors=0xff8a4c:scale=sqrt,format=rgba[ww]`,
    `[wbg][ww]overlay=${pad}:4,format=rgb24${waveDecor ? ',' + waveDecor : ''}[wave]`,
    '[grid][wave]vstack=inputs=2[out]',
  );
  return parts.join(';');
}

function buildStandaloneAudioWaveFilter({ dur, fontFile }) {
  const W = 1440;
  const H = 260;
  const pad = 16;
  const plotW = W - pad * 2;
  const plotH = H - 46;
  const escapedFont = fontFile ? escapeFilterValue(fontFile) : null;
  const span = Math.max(0.1, dur);
  const step = span > 120 ? 10 : span > 40 ? 5 : span > 12 ? 2 : 1;
  const marks = [];
  for (let t = step; t < span - step * 0.25; t += step) {
    const x = pad + Math.round((t / span) * plotW);
    marks.push(`drawbox=x=${x}:y=10:w=1:h=${plotH}:color=white@0.22:t=fill`);
    if (escapedFont) {
      marks.push(`drawtext=fontfile='${escapedFont}':expansion=none:text='${escapeFilterValue(fmtSec(t))}':x=${Math.max(pad, x - 12)}:y=${H - 26}:fontsize=13:fontcolor=0x9fb0c7`);
    }
  }
  if (escapedFont) {
    marks.push(
      `drawtext=fontfile='${escapedFont}':expansion=none:text='0.0s':x=${pad}:y=${H - 26}:fontsize=13:fontcolor=white`,
      `drawtext=fontfile='${escapedFont}':expansion=none:text='${escapeFilterValue('BGM / AUDIO WAVEFORM | ' + fmtSec(dur))}':x=${pad}:y=8:fontsize=14:fontcolor=0xff9d66:box=1:boxcolor=black@0.65:boxborderw=4`,
      `drawtext=fontfile='${escapedFont}':expansion=none:text='${escapeFilterValue(fmtSec(dur))}':x=w-text_w-${pad}:y=${H - 26}:fontsize=13:fontcolor=white`,
    );
  }
  const decor = marks.length ? ',' + marks.join(',') : '';
  return [
    `color=c=0x0b0f19:s=${W}x${H}:d=1,format=rgba[bg]`,
    `[0:a:0]aformat=channel_layouts=mono,showwavespic=s=${plotW}x${plotH}:colors=0xff8a4c:scale=sqrt,format=rgba[wv]`,
    `[bg][wv]overlay=${pad}:10,format=rgb24${decor}[out]`,
  ].join(';');
}

async function renderVideoContactSheet({ ffmpegBin, srcPath, outPath, times, dur, w, h, fontFile, withWaveform, signal }) {
  const layout = gridLayoutFor(times.length, w, h);
  const runOnce = async (effectiveTimes, useFont, includeWave) => {
    const inputs = effectiveTimes.flatMap((sec) => [...mediaInputOptions, '-ss', String(sec), '-i', srcPath]);
    const audioInputIndex = effectiveTimes.length;
    if (includeWave) inputs.push(...mediaInputOptions, '-i', srcPath);
    const filter = buildVideoSheetFilter({
      times: effectiveTimes,
      dur,
      layout,
      fontFile: useFont,
      withWaveform: includeWave,
      audioInputIndex,
    });
    await run(ffmpegBin, [
      '-nostdin', '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', filter,
      '-map', '[out]',
      '-frames:v', '1',
      '-an',
      '-map_metadata', '-1',
      outPath,
    ], { signal, windowsHide: true, timeout: 45_000, maxBuffer: 1024 * 1024 });
  };

  try {
    await runOnce(times, fontFile, withWaveform);
  } catch (err) {
    signal?.throwIfAborted?.();
    // Retry stepping back the tail frame slightly and dropping font/waveform only if needed
    const safeTimes = times.map((t, idx) => (idx === times.length - 1 ? Math.max(0, t - 0.35) : t));
    try {
      await runOnce(safeTimes, null, withWaveform);
    } catch {
      signal?.throwIfAborted?.();
      if (withWaveform) await runOnce(safeTimes, null, false);
      else throw err;
    }
  }
}

async function renderStandaloneAudioWaveform({ ffmpegBin, srcPath, outPath, dur, fontFile, signal }) {
  const attempt = async (useFont) => {
    const filter = buildStandaloneAudioWaveFilter({ dur, fontFile: useFont });
    await run(ffmpegBin, [
      '-nostdin', '-v', 'error', '-y',
      ...mediaInputOptions, '-i', srcPath,
      '-filter_complex', filter,
      '-map', '[out]',
      '-frames:v', '1',
      '-an',
      '-map_metadata', '-1',
      outPath,
    ], { signal, windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 });
  };
  try {
    await attempt(fontFile);
  } catch {
    signal?.throwIfAborted?.();
    await attempt(null);
  }
}

async function extractCompactMp3({ ffmpegBin, srcPath, outPath, bitrate = '64k', signal }) {
  await run(ffmpegBin, [
    '-nostdin', '-v', 'error', '-y',
    ...mediaInputOptions, '-i', srcPath,
    '-vn',
    '-ac', '1',
    '-ar', '24000',
    '-c:a', 'libmp3lame',
    '-b:a', bitrate,
    '-map_metadata', '-1',
    outPath,
  ], { signal, windowsHide: true, timeout: 45_000, maxBuffer: 1024 * 1024 });
}

async function probeImageSize(ffprobeBin, filePath, signal) {
  const { stdout } = await run(ffprobeBin, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'json',
    filePath,
  ], { signal, windowsHide: true, timeout: 10_000, maxBuffer: 128 * 1024 });
  const info = JSON.parse(stdout);
  const stream = Array.isArray(info?.streams) ? info.streams[0] : null;
  return { w: Number(stream?.width ?? 0) || 0, h: Number(stream?.height ?? 0) || 0 };
}

async function renderPackedImageSheet({ ffmpegBin, ffprobeBin, srcPaths, outPath, signal }) {
  const sizes = [];
  for (const srcPath of srcPaths) sizes.push(await probeImageSize(ffprobeBin, srcPath, signal));
  const maxWidth = Math.max(1, ...sizes.map((s) => s.w).filter((w) => w > 0));
  const commonW = maxWidth % 2 ? maxWidth + 1 : maxWidth;
  const chains = srcPaths.map((_, i) => `[${i}:v]scale=${commonW}:-2:flags=lanczos,format=rgb24[s${i}]`);
  const stackInputs = srcPaths.map((_, i) => `[s${i}]`).join('');
  const filter = `${chains.join(';')};${stackInputs}vstack=inputs=${srcPaths.length}[out]`;
  await run(ffmpegBin, [
    '-nostdin', '-v', 'error', '-y',
    ...srcPaths.flatMap((p) => ['-i', p]),
    '-filter_complex', filter,
    '-map', '[out]',
    '-frames:v', '1',
    '-an',
    '-map_metadata', '-1',
    outPath,
  ], { signal, windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 });
}

async function packExportedAttachments({
  ffmpegBin,
  ffprobeBin,
  outDir,
  exported,
  detailOf,
  maxAttachments,
  signal,
}) {
  const rawCount = exported.length;
  const rawAudios = exported.filter((e) => e.kind === 'audio');
  const rawImages = exported.filter((e) => e.kind === 'image');
  // Reserve attachment slots for .mp3 audio first; only as many as fit in maxAttachments.
  const keptAudios = rawAudios.slice(0, maxAttachments);
  const droppedAudios = rawAudios.slice(maxAttachments);
  const remainingSlots = Math.max(0, maxAttachments - keptAudios.length);
  const droppedImages = [];
  const finalImages = [];
  const usedNames = new Set(readdirSync(outDir));
  let packedCount = 0;

  const removeOutFile = (name) => {
    const target = assertInsideWorkbench({ data: outDir }, join(outDir, name));
    rmSync(target, { force: true });
  };

  for (const audio of droppedAudios) removeOutFile(audio.name);

  if (remainingSlots === 0) {
    for (const image of rawImages) {
      removeOutFile(image.name);
      droppedImages.push(image);
    }
  } else if (rawImages.length <= remainingSlots) {
    finalImages.push(...rawImages);
  } else {
    // Distribute images across the remaining attachment slots with balanced, contiguous groups.
    const groups = remainingSlots;
    const base = Math.floor(rawImages.length / groups);
    const rem = rawImages.length % groups;
    let cursor = 0;
    let packSeq = 0;
    for (let g = 0; g < groups; g++) {
      const size = base + (g < rem ? 1 : 0);
      const members = rawImages.slice(cursor, cursor + size);
      cursor += size;
      if (members.length === 1) {
        finalImages.push(members[0]);
        continue;
      }
      packSeq += 1;
      let packedName = `packed-${String(packSeq).padStart(2, '0')}.png`;
      while (usedNames.has(packedName)) {
        packSeq += 1;
        packedName = `packed-${String(packSeq).padStart(2, '0')}.png`;
      }
      usedNames.add(packedName);
      const outPath = assertInsideWorkbench({ data: outDir }, join(outDir, packedName));
      try {
        await renderPackedImageSheet({
          ffmpegBin,
          ffprobeBin,
          srcPaths: members.map((m) => assertInsideWorkbench({ data: outDir }, join(outDir, m.name))),
          outPath,
          signal,
        });
        if (!existsSync(outPath) || statSync(outPath).size <= 0) throw Error('packed image missing');
        for (const member of members) removeOutFile(member.name);
        const framesSum = members.reduce((sum, m) => sum + (Number(m.frames) || 0), 0);
        const entry = {
          name: packedName,
          kind: 'image',
          assetPath: members[0].assetPath,
          packed: true,
          sources: members.map((m) => {
            const src = { name: m.name, assetPath: m.assetPath };
            if (m.frames != null) src.frames = m.frames;
            if (m.hasWave != null) src.hasWave = m.hasWave;
            return src;
          }),
        };
        if (framesSum > 0) entry.frames = framesSum;
        if (members.some((m) => m.hasWave)) entry.hasWave = true;
        const membersDetail = members
          .map((m, i) => `${i + 1}) ${m.name} -> ${detailOf.get(m)}`)
          .join('；');
        detailOf.set(
          entry,
          `合并拼图（因单次最多 ${maxAttachments} 个附件限制，已用 FFmpeg vstack 纵向合并 ${members.length} 张原图：${membersDetail}）`,
        );
        finalImages.push(entry);
        packedCount += 1;
      } catch (err) {
        signal?.throwIfAborted?.();
        rmSync(outPath, { force: true });
        // Fallback keeps the attachment limit: retain the first sheet, drop the rest deterministically.
        finalImages.push(members[0]);
        for (const member of members.slice(1)) {
          removeOutFile(member.name);
          droppedImages.push(member);
        }
      }
    }
  }

  const finalFiles = [...keptAudios, ...finalImages];
  const droppedCount = droppedAudios.length + droppedImages.length;
  const mappingLines = finalFiles.map((e) => `- ${e.name} -> ${detailOf.get(e)}`);
  const droppedLines = [];
  if (droppedAudios.length) {
    droppedLines.push(
      `- 未导出（因单次最多 ${maxAttachments} 个附件限制，已按导出顺序保留前 ${keptAudios.length} 个音频，以下 ${droppedAudios.length} 个音频超出上限）：` +
      droppedAudios.map((e) => `${e.name} -> ${detailOf.get(e)}`).join('；'),
    );
  }
  if (droppedImages.length) {
    const reason = remainingSlots === 0
      ? `附件位已全部用于 ${keptAudios.length} 个 .mp3 音频`
      : '图片合并失败后按顺序保留首张';
    droppedLines.push(
      `- 未导出（因单次最多 ${maxAttachments} 个附件限制，${reason}，以下 ${droppedImages.length} 张图片未包含在附件中）：` +
      droppedImages.map((e) => `${e.name} -> ${detailOf.get(e)}`).join('；'),
    );
  }
  const summaryParts = [
    `注意：本次原始导出共 ${rawCount} 个文件，超过单次最多 ${maxAttachments} 个附件的限制；已优先保留 ${keptAudios.length} 个 .mp3 音频`,
    packedCount > 0 ? `并用 FFmpeg vstack 将原图合并为 ${packedCount} 张合并拼图（packed-*.png，原单张拼图已从文件夹移除）` : '',
    droppedCount > 0 ? `另有 ${droppedCount} 个文件因超出上限未导出` : '',
    `最终导出 ${finalFiles.length} 个附件，详见下方映射。`,
  ].filter(Boolean);
  return {
    files: finalFiles,
    packedCount,
    droppedCount,
    mappingLines,
    droppedLines,
    summaryLine: summaryParts.join('，').replace('，详见', '。详见'),
  };
}

export function openFolderInExplorer(dirPath, { platform = process.platform, spawnFn = spawn, env = process.env } = {}) {
  if (env.OPENFILM_CITY_NO_OPEN === '1') return { ok: true, skipped: true };
  const target = resolve(dirPath);
  if (!existsSync(target) || !statSync(target).isDirectory()) return { ok: false, skipped: false };
  try {
    let child;
    if (platform === 'win32') {
      const explorer = join(env.SystemRoot || 'C:\\Windows', 'explorer.exe');
      child = spawnFn(explorer, [target], { stdio: 'ignore', detached: true, windowsHide: false });
    } else if (platform === 'darwin') {
      child = spawnFn('open', [target], { stdio: 'ignore', detached: true });
    } else {
      child = spawnFn('xdg-open', [target], { stdio: 'ignore', detached: true });
    }
    child.on('error', () => {});
    child.unref?.();
    return { ok: true, skipped: false };
  } catch {
    return { ok: false, skipped: false };
  }
}

/**
 * Export contact-sheet PNGs and/or compact MP3 audio files for the bound project copy
 * into `<copy.folder>/.openfilm/keyframes/`.
 * Keep the output directory strictly media attachments (.png / .mp3) so the user can
 * press Ctrl+A in Explorer and drag everything directly into Web Gemini.
 */
export async function generateProjectKeyframes(copy, assets, rawOptions = {}, { onProgress, signal } = {}) {
  const maxAttachments = normalizeMaxAttachments(rawOptions?.maxAttachments);
  const options = { ...normalizeKeyframeOptions(rawOptions), maxAttachments };
  const { ffmpegDir } = runtimes();
  if (!ffmpegDir) throw Error('未找到 OpenFilm 随附的 FFmpeg 运行时。');
  const executableSuffix = process.platform === 'win32' ? '.exe' : '';
  const ffmpegBin = join(ffmpegDir, `ffmpeg${executableSuffix}`);
  const ffprobeBin = join(ffmpegDir, `ffprobe${executableSuffix}`);
  if (!existsSync(ffmpegBin) || !existsSync(ffprobeBin)) {
    throw Error('未找到本机 ffmpeg 或 ffprobe。');
  }

  const scoped = { data: copy.folder };
  const media = projectMedia(copy.folder);
  const outDir = assertInsideWorkbench(scoped, join(copy.folder, '.openfilm', 'keyframes'));
  mkdirSync(outDir, { recursive: true });

  // Clean previous exported media files in `.openfilm/keyframes` so new settings don't mix with old runs
  for (const ent of readdirSync(outDir, { withFileTypes: true })) {
    if (ent.isFile()) {
      rmSync(assertInsideWorkbench({ data: outDir }, join(outDir, ent.name)), { force: true });
    }
  }

  const videos = (Array.isArray(assets) ? assets : []).filter((a) => a.kind === 'video');
  const audios = (Array.isArray(assets) ? assets : [])
    .filter((a) => a.kind === 'audio' && !isBuiltinShortAudio(a));

  const wantVideoSheets = options.audioMode !== 'audio_only';
  const wantWaveOnVideo = ['waveform', 'waveform_bgm', 'waveform_all'].includes(options.audioMode);
  const wantAudioWaveSheets = ['waveform', 'waveform_bgm', 'waveform_all', 'audio_only'].includes(options.audioMode);
  const wantBgmMp3 = ['waveform_bgm', 'waveform_all', 'audio_only'].includes(options.audioMode);
  const wantVideoMp3 = ['waveform_all', 'audio_only'].includes(options.audioMode);

  const workItems = [
    ...(wantVideoSheets || wantVideoMp3 ? videos.map((asset, idx) => ({ type: 'video', asset, idx: idx + 1 })) : []),
    ...(wantAudioWaveSheets || wantBgmMp3 ? audios.map((asset, idx) => ({ type: 'audio', asset, idx: idx + 1 })) : []),
  ];

  if (!workItems.length) {
    throw Error(options.audioMode === 'audio_only' ? '当前工程中没有可提取的音视频素材。' : '当前工程中没有可抽帧的视频素材。');
  }

  const fontFile = findOverlayFont();
  const exported = [];
  const detailOf = new Map();
  let skippedCount = 0;
  let done = 0;
  const total = workItems.length;
  onProgress?.({ done, total });

  for (const item of workItems) {
    signal?.throwIfAborted?.();
    const srcPath = media.resolve(item.asset.path);
    if (!srcPath) {
      skippedCount += 1;
      done += 1;
      onProgress?.({ done, total });
      continue;
    }

    try {
      const meta = await probeMedia(ffprobeBin, srcPath, signal);
      const prefix = String(item.idx).padStart(2, '0');
      const stem = sanitizeStem(item.asset.path);

      if (item.type === 'video') {
        if (wantVideoSheets && meta.hasVideo && meta.dur > 0) {
          const count = computeFrameCount(meta.dur, options);
          const times = computeSampleTimes(meta.dur, meta.videoDur, meta.fps, count);
          const fileName = `${prefix}-${stem}.png`;
          const outPath = assertInsideWorkbench({ data: outDir }, join(outDir, fileName));
          const drawWave = wantWaveOnVideo && meta.hasAudio;
          await renderVideoContactSheet({
            ffmpegBin,
            srcPath,
            outPath,
            times,
            dur: meta.dur,
            w: meta.w,
            h: meta.h,
            fontFile,
            withWaveform: drawWave,
            signal,
          });
          if (existsSync(outPath) && statSync(outPath).size > 0) {
            const entry = { name: fileName, kind: 'image', assetPath: item.asset.path, frames: times.length, hasWave: drawWave };
            exported.push(entry);
            detailOf.set(
              entry,
              `${item.asset.path}（时长 ${fmtSec(meta.dur)}，${times.length} 帧：${times.map(fmtSec).join(', ')}${drawWave ? '，底部含音频波形' : meta.hasAudio ? '' : '，无音轨'}）`,
            );
          }
        }
        if (wantVideoMp3 && meta.hasAudio && meta.dur > 0) {
          const mp3Name = `${prefix}-${stem}-原声.mp3`;
          const mp3Path = assertInsideWorkbench({ data: outDir }, join(outDir, mp3Name));
          await extractCompactMp3({ ffmpegBin, srcPath, outPath: mp3Path, bitrate: '64k', signal });
          if (existsSync(mp3Path) && statSync(mp3Path).size > 0) {
            const entry = { name: mp3Name, kind: 'audio', assetPath: item.asset.path };
            exported.push(entry);
            detailOf.set(entry, `${item.asset.path} 的提取原声（时长 ${fmtSec(meta.dur)}）`);
          }
        }
      } else if (item.type === 'audio' && meta.hasAudio && meta.dur > 0) {
        const audioPrefix = `BGM${prefix}`;
        if (wantAudioWaveSheets) {
          const waveName = `${audioPrefix}-${stem}-波形.png`;
          const wavePath = assertInsideWorkbench({ data: outDir }, join(outDir, waveName));
          await renderStandaloneAudioWaveform({ ffmpegBin, srcPath, outPath: wavePath, dur: meta.dur, fontFile, signal });
          if (existsSync(wavePath) && statSync(wavePath).size > 0) {
            const entry = { name: waveName, kind: 'image', assetPath: item.asset.path };
            exported.push(entry);
            detailOf.set(entry, `${item.asset.path} 的音乐音量/鼓点波形图（时长 ${fmtSec(meta.dur)}）`);
          }
        }
        if (wantBgmMp3) {
          const mp3Name = `${audioPrefix}-${stem}.mp3`;
          const mp3Path = assertInsideWorkbench({ data: outDir }, join(outDir, mp3Name));
          await extractCompactMp3({ ffmpegBin, srcPath, outPath: mp3Path, bitrate: '96k', signal });
          if (existsSync(mp3Path) && statSync(mp3Path).size > 0) {
            const entry = { name: mp3Name, kind: 'audio', assetPath: item.asset.path };
            exported.push(entry);
            detailOf.set(entry, `${item.asset.path} 的音乐音频（时长 ${fmtSec(meta.dur)}，可听节奏与副歌高潮）`);
          }
        }
      }
    } catch (err) {
      signal?.throwIfAborted?.();
      skippedCount += 1;
    }

    done += 1;
    onProgress?.({ done, total });
  }

  if (!exported.length) {
    throw Error(options.audioMode === 'audio_only' ? '所选素材均无音轨，未提取到音频文件。' : '未能从当前素材生成关键帧或音频，请检查素材编码。');
  }

  let finalFiles = exported;
  let packed = false;
  let packedCount = 0;
  let droppedCount = 0;
  let mappingLines = exported.map((e) => `- ${e.name} -> ${detailOf.get(e)}`);
  let packingSummary = '';
  let droppedLines = [];
  if (exported.length > maxAttachments) {
    const packedResult = await packExportedAttachments({
      ffmpegBin,
      ffprobeBin,
      outDir,
      exported,
      detailOf,
      maxAttachments,
      signal,
    });
    finalFiles = packedResult.files;
    packed = true;
    packedCount = packedResult.packedCount;
    droppedCount = packedResult.droppedCount;
    mappingLines = packedResult.mappingLines;
    packingSummary = packedResult.summaryLine;
    droppedLines = packedResult.droppedLines;
  }
  const imageCount = finalFiles.filter((f) => f.kind === 'image').length;
  const audioCount = finalFiles.filter((f) => f.kind === 'audio').length;
  const totalFrames = finalFiles.reduce((sum, f) => sum + (Number(f.frames) || 0), 0);

  const note = [
    '我已上传工程素材的关键帧拼图/音频附件，对应关系如下（每格左上角标有帧序号与秒数）：',
    ...(packingSummary ? [packingSummary] : []),
    ...mappingLines,
    ...droppedLines,
    '',
    '请结合这些附件与 @OpenFilmCut 读取到的工程信息完成选镜与剪辑，调用 validate_plan 校验通过后直接调用 submit_plan 应用到本机 OpenFilm 桌面版。',
  ].join('\n');

  return {
    outDir,
    options,
    files: finalFiles,
    imageCount,
    audioCount,
    totalFrames,
    skippedCount,
    maxAttachments,
    packed,
    packedCount,
    droppedCount,
    note,
  };
}
