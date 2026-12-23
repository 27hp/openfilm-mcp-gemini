// @ts-check
/** Open the Studio URL with a browser. On Windows prefer installed Chrome, then the registered URL handler. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const WINDOWS_BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Mozilla Firefox/firefox.exe',
];

/**
 * @param {string} url
 * @param {{ platform?: NodeJS.Platform, spawnFn?: typeof spawn, exists?: (p: string) => boolean, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<{ ok: boolean, command: string | null, tried: string[] }>}
 */
export async function openBrowser(url, { platform = process.platform, spawnFn = spawn, exists = existsSync, env = process.env } = {}) {
  /** @type {{ cmd: string, args: string[], opts: Record<string, unknown> }[]} */
  const candidates = [];
  if (platform === 'win32') {
    for (const exe of WINDOWS_BROWSERS.slice(0, 2)) if (exists(exe)) candidates.push({ cmd: exe, args: [url], opts: {} });
    candidates.push({ cmd: env.ComSpec || 'cmd.exe', args: ['/d', '/c', 'start', '""', `"${url}"`], opts: { windowsVerbatimArguments: true, windowsHide: true } });
    for (const exe of WINDOWS_BROWSERS.slice(2)) if (exists(exe)) candidates.push({ cmd: exe, args: [url], opts: {} });
  } else if (platform === 'darwin') {
    if (exists('/Applications/Google Chrome.app')) {
      candidates.push({ cmd: 'open', args: ['-a', '/Applications/Google Chrome.app', url], opts: {} });
    }
    candidates.push({ cmd: 'open', args: [url], opts: {} });
  } else {
    candidates.push({ cmd: 'xdg-open', args: [url], opts: {} });
  }

  /** @type {string[]} */
  const tried = [];
  for (const c of candidates) {
    tried.push(c.cmd);
    const ok = await new Promise((resolve) => {
      let settled = false;
      const finish = (/** @type {boolean} */ v) => { if (!settled) { settled = true; resolve(v); } };
      /** @type {any} */
      let child;
      try {
        child = spawnFn(c.cmd, c.args, { stdio: 'ignore', detached: true, ...c.opts });
      } catch { return finish(false); }
      child.once('error', () => finish(false));
      child.once('spawn', () => { try { child.unref?.(); } catch { /* ignore */ } finish(true); });
      /* spawn is emitted almost at once; the timer only guards a strange child_process implementation */
      const timer = setTimeout(() => finish(true), 1500);
      if (typeof timer.unref === 'function') timer.unref();
    });
    if (ok) return { ok: true, command: c.cmd, tried };
  }
  return { ok: false, command: null, tried };
}
