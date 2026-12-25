// Render a contact sheet of the current (composited) timeline with OpenFilm's own look renderer:
// final frames with titles/motion graphics/transitions plus the mixed audio waveform and time labels.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertInsideWorkbench, buildEnv, dataPaths, OPENFILM_DIR, runtimes } from './config.mjs';
import { syncProjectMedia } from './media-links.mjs';
import { sessionRoot } from './project-copy.mjs';

const WORKER = fileURLToPath(new URL('./preview-sheet-worker.mjs', import.meta.url));
const MARKER = '__PREVIEW_SHEET__';
const OUTPUT_NAME = 'preview-sheet.png';

function parseResult(stdout) {
  const index = stdout.lastIndexOf(MARKER);
  if (index < 0) return null;
  const line = stdout.slice(index + MARKER.length).split(/\r?\n/)[0];
  try { return JSON.parse(line); } catch { return null; }
}

export async function generatePreviewSheet(folder, {
  data,
  count = 12,
  signal,
  timeoutMs = 120000,
  openfilmDir = OPENFILM_DIR,
} = {}) {
  if (typeof folder !== 'string' || !folder) throw Error('Project folder is required.');
  if (signal?.aborted) throw Error('已取消导出。');
  const safeFolder = assertInsideWorkbench({ data: folder }, folder, '工程目录');
  const paths = typeof data === 'string'
    ? dataPaths(data)
    : (data && typeof data === 'object' && data.data ? data : null);
  const isIsolatedCopy = Boolean(
    paths?.home && paths?.library
    && dirname(resolve(paths.data)) === sessionRoot
    && dirname(resolve(safeFolder)) === resolve(paths.library),
  );
  // `look` resolves virtual assets through the native manifest and scoped Studio permissions.
  if (isIsolatedCopy) syncProjectMedia(safeFolder, paths);
  const rt = runtimes(openfilmDir);
  const node = rt.node ?? process.execPath;
  const env = buildEnv(isIsolatedCopy ? { data: paths, openfilmDir } : { openfilmDir });
  const frames = Math.min(24, Math.max(1, Math.round(Number(count) || 12)));

  const stdout = await new Promise((resolveOut, reject) => {
    const child = spawn(node, [WORKER, safeFolder, String(frames)], {
      cwd: safeFolder,
      env: { ...env, OPENFILM_DIR: openfilmDir },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let output = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      try { child.kill(); } catch { /* already gone */ }
      finish(reject, Error('已取消导出。'));
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(reject, Error('导出当前成片画面拼图超时，请稍后重试。'));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.once('error', () => finish(reject, Error('无法启动成片画面拼图渲染。')));
    child.once('close', () => finish(resolveOut, output));
  });

  if (signal?.aborted) throw Error('已取消导出。');
  const result = parseResult(stdout);
  if (!result) throw Error('导出当前成片画面拼图失败，请检查时间线是否包含可播放画面。');
  if (!result.ok || !Array.isArray(result.files) || !result.files.length) {
    throw Error('导出当前成片画面拼图失败，请检查时间线是否包含可播放画面。');
  }
  const cacheDir = assertInsideWorkbench({ data: safeFolder }, join(safeFolder, '.openfilm', 'cache', 'look'));
  const source = assertInsideWorkbench({ data: cacheDir }, result.files[0]);
  const sourceStat = lstatSync(source);
  if (!source.endsWith('.png') || !sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw Error('OpenFilm 没有生成可用的成片拼图。');
  }
  const outDir = assertInsideWorkbench({ data: safeFolder }, join(safeFolder, '.openfilm', 'preview'));
  mkdirSync(outDir, { recursive: true });
  const dest = assertInsideWorkbench({ data: outDir }, join(outDir, OUTPUT_NAME));
  const temp = join(outDir, `.preview-${randomUUID()}.png`);
  try {
    copyFileSync(source, temp);
    renameSync(temp, dest);
  } finally {
    rmSync(temp, { force: true });
  }

  const framesLine = (result.lines ?? []).find((line) => typeof line === 'string' && line.startsWith('  frames  '))?.trim() ?? '';
  const frameCount = (framesLine.match(/#\d+/g) ?? []).length || frames;
  const warnings = (result.lines ?? [])
    .filter((line) => typeof line === 'string' && line.startsWith('! '))
    .map((line) => line.slice(2).trim());
  const note = [
    `当前成片画面拼图（共 ${frameCount} 帧，含时间轴秒数与混音波形）。`,
    framesLine ? `帧时间：${framesLine.replace(/^frames\s+/, '')}` : '',
    warnings.length ? `OpenFilm 检查提示：${warnings.join('；')}` : '',
    '每格左上角标有 #帧序号 与对应秒数；请把这张图拖入 Gemini 对话，让 Gemini 对照成片画面检查标题遮挡、转场切点、字幕排版与动效。',
  ].filter(Boolean).join('\n');

  return { outDir, file: dest, name: OUTPUT_NAME, frameCount, framesLine, note, lines: result.lines ?? [] };
}
