// Shared helpers for the workbench tests: fictional media made with OpenFilm's bundled ffmpeg, Chrome driven by
// OpenFilm's bundled playwright-core, launcher invocations.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OPENFILM_DIR, WORKBENCH_ROOT, runtimes } from '../src/config.mjs';

export const LAUNCHER = join(WORKBENCH_ROOT, 'src', 'launcher.mjs');

/** Run the launcher as the .cmd files do (bundled Node when present), with a given data folder. */
export function runLauncher(args, { data, timeout = 60_000, env = {} } = {}) {
  const node = runtimes().node ?? process.execPath;
  return execFileSync(node, [LAUNCHER, ...args], {
    env: { ...process.env, ...(data ? { OPENFILM_WORKBENCH_DATA: data } : {}), ...env },
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

/** Fictional media: two short videos with sound, a music track and a title still. */
export function makeMedia(projectFolder) {
  const assets = join(projectFolder, 'assets');
  mkdirSync(assets, { recursive: true });
  const rt = runtimes();
  if (!rt.ffmpegDir) throw new Error('bundled ffmpeg not found');
  const ff = join(rt.ffmpegDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const run = (args) => execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit', windowsHide: true });
  const out = (name) => join(assets, name);
  if (!existsSync(out('clip-a.mp4'))) {
    run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', out('clip-a.mp4')]);
  }
  if (!existsSync(out('clip-b.mp4'))) {
    run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=6', '-vf', 'hue=h=120',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', out('clip-b.mp4')]);
  }
  if (!existsSync(out('music.mp3'))) {
    run(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=20', '-c:a', 'libmp3lame', out('music.mp3')]);
  }
  if (!existsSync(out('title.png'))) {
    run(['-f', 'lavfi', '-i', 'color=c=0x2244aa:size=800x200', '-frames:v', '1', out('title.png')]);
  }
  return assets;
}

/** Launch OpenFilm’s bundled Chromium with a dedicated synthetic test profile. */
export async function launchBrowser(profileDir, { executablePath, viewport = { width: 1600, height: 950 } } = {}) {
  const browserDir = runtimes().playwrightDir;
  if (!browserDir) throw new Error('bundled Playwright Chromium not found');
  process.env.PLAYWRIGHT_BROWSERS_PATH = browserDir;
  const require = createRequire(join(OPENFILM_DIR, 'package.json'));
  const { chromium } = require('playwright-core');
  mkdirSync(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: true, executablePath, viewport, locale: 'zh-CN',
  });
  return { context };
}

/** A chat answer as Gemini writes it: words around a ```json code block. */
export const chatAnswer = (plan) => `好的，下面是剪辑方案：\n\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\`\n\n复制回 OpenFilm 即可。`;
