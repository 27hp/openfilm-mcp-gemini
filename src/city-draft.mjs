import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { OPENFILM_DIR, runtimes } from './config.mjs';
import { projectMedia } from './media-links.mjs';
import { assetsOf } from '../plugin/web-ai-bridge/core/context.mjs';

const run = promisify(execFile);
const formats = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi';
const fractions = [0.05, 0.22, 0.40, 0.58, 0.76, 0.93];

function findOverlayFont() {
  const candidates = [
    join(OPENFILM_DIR, 'library', 'text', 'text', 'files', 'fonts', 'ZCOOLKuaiLe.ttf'),
    ...(process.platform === 'darwin'
      ? ['/System/Library/Fonts/Helvetica.ttc', '/System/Library/Fonts/Supplemental/Arial.ttf']
      : [
        join(process.env.SystemRoot || 'C:/Windows', 'Fonts', 'segoeui.ttf'),
        join(process.env.SystemRoot || 'C:/Windows', 'Fonts', 'arial.ttf'),
      ]),
  ];
  return candidates.find((file) => existsSync(file)) ?? null;
}

const escapeFilterValue = (value) => value.replace(/\\/g, '/').replace(/([:'\\])/g, '\\$1');
const formatTimestamp = (sec) => `${(Math.round(sec * 10) / 10).toFixed(1)}s`;

function buildContactSheetFilter(seconds, size, fontFile) {
  const escapedFont = fontFile ? escapeFilterValue(fontFile) : null;
  const cells = seconds.map((sec, i) => {
    const base = `[${i}:V:0]scale=${size}:force_original_aspect_ratio=decrease,pad=${size}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS`;
    const overlay = escapedFont
      ? `,drawtext=fontfile='${escapedFont}':text='${formatTimestamp(sec)}':x=8:y=8:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=5`
      : '';
    return `${base}${overlay}[v${i}]`;
  });
  cells.push('[v0][v1][v2]hstack=inputs=3:shortest=1[r0]');
  cells.push('[v3][v4][v5]hstack=inputs=3:shortest=1[r1]');
  cells.push('[r0][r1]vstack=inputs=2:shortest=1[out]');
  return cells.join(';');
}

// Prepare a bounded set of silent 3x2 contact-sheet strips before opening the gateway.
// Only the bound project's verified, listed videos can become FFmpeg inputs.
export async function sampleVideos(fixture, input, signal, { assetId, maxVideos = 6 } = {}) {
  const { ffmpegDir } = runtimes();
  if (!ffmpegDir) return [];
  const binary = join(ffmpegDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  let videos = assetsOf(input.files).slice(0, 400).filter((asset) => asset.kind === 'video');
  if (typeof assetId === 'string' && assetId.trim()) {
    const wanted = assetId.trim();
    videos = videos.filter((asset) => asset.id === wanted || asset.path === wanted);
  }
  const images = [];
  const started = Date.now();
  let overlayFont = findOverlayFont();
  fixture.verifyInputs?.();
  const media = projectMedia(fixture.folder);

  const encodeSheet = (sources, filterComplex, quality = 6) => run(binary, [
    '-nostdin', '-v', 'error', ...sources, '-filter_complex', filterComplex,
    '-map', '[out]', '-frames:v', '1', '-an', '-map_metadata', '-1',
    '-c:v', 'mjpeg', '-q:v', String(quality), '-f', 'image2pipe', 'pipe:1',
  ], { ...(signal ? { signal } : {}), windowsHide: true, timeout: 8000, maxBuffer: 512 * 1024, encoding: 'buffer' });

  const limit = Math.max(1, Math.min(12, Number(maxVideos) || 6));
  for (const asset of videos.slice(0, limit)) {
    if (signal?.aborted || Date.now() - started >= 20000) break;
    if (!asset.dur) continue;
    fixture.verifyInputs?.();
    const path = media.resolve(asset.path);
    if (!path) continue;
    const seconds = fractions.map((fraction) => Math.floor(asset.dur * fraction * 1000) / 1000);
    const sources = seconds.flatMap((at) => [
      '-protocol_whitelist', 'file', '-format_whitelist', formats, '-ss', String(at), '-i', path,
    ]);
    const size = asset.h > asset.w ? '180:320' : '320:180';
    try {
      let stdout;
      let usedFilter;
      if (overlayFont) {
        try {
          usedFilter = buildContactSheetFilter(seconds, size, overlayFont);
          ({ stdout } = await encodeSheet(sources, usedFilter, 6));
        } catch {
          signal?.throwIfAborted?.();
          overlayFont = null;
          usedFilter = buildContactSheetFilter(seconds, size, null);
          ({ stdout } = await encodeSheet(sources, usedFilter, 6));
        }
      } else {
        usedFilter = buildContactSheetFilter(seconds, size, null);
        ({ stdout } = await encodeSheet(sources, usedFilter, 6));
      }
      // Keep each contact sheet compact (~<= 72 KiB raw / ~96 KiB base64) so 6 videos
      // fit comfortably inside web Gemini's MCP response budget even on high-texture footage.
      if (stdout.length > 72 * 1024) {
        const smaller = await encodeSheet(sources, usedFilter, 9).catch(() => null);
        if (smaller?.stdout?.length > 2 && smaller.stdout.readUInt16BE() === 0xffd8 && smaller.stdout.length < stdout.length) {
          stdout = smaller.stdout;
        }
      }
      if (stdout.length > 2 && stdout.readUInt16BE() === 0xffd8) {
        images.push({ asset: asset.id, seconds, grid: '3x2', data: stdout.toString('base64') });
      }
    } catch {
      // An undecodable asset has no image. Its label must never shift to another strip.
      signal?.throwIfAborted?.();
    }
  }
  fixture.verifyInputs?.();
  return images;
}
