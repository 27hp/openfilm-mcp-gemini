// Child process for preview-sheet.mjs. Runs OpenFilm's own `film look` in a clean environment
// (ffmpeg + bundled Playwright Chromium on PATH/PLAYWRIGHT_BROWSERS_PATH) and prints the result as JSON.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPENFILM_DIR } from './config.mjs';

const [folder, countArg] = process.argv.slice(2);
const count = Math.min(24, Math.max(1, Math.round(Number(countArg) || 12)));
const marker = '\n__PREVIEW_SHEET__';
try {
  const mod = await import(pathToFileURL(join(OPENFILM_DIR, 'plugins/film/lib/look.mjs')).href);
  const res = await mod.look([folder], { count, offline: true });
  process.stdout.write(marker + JSON.stringify({ ok: res.ok, lines: res.lines, files: res.files }) + '\n');
} catch (error) {
  process.stdout.write(marker + JSON.stringify({ ok: false, lines: [], files: [], error: error?.message ?? 'preview failed' }) + '\n');
  process.exitCode = 1;
}
