// @ts-check
/** Open the Studio URL with a browser. On Windows follow the user's default browser when known (including Edge), otherwise prefer installed Chrome, then the registered URL handler. */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const WINDOWS_BROWSERS = [
  { id: 'chrome', paths: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'] },
  { id: 'edge', paths: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'] },
  { id: 'firefox', paths: ['C:/Program Files/Mozilla Firefox/firefox.exe'] },
];

/**
 * Read the Windows https URL handler from the registry. Only the browser family is
 * returned, never any command line or user data.
 * @returns {'chrome'|'edge'|'firefox'|'other'|null}
 */
export function detectWindowsDefaultBrowser({ env = process.env, execFileSyncFn = execFileSync } = {}) {
  try {
    const reg = env.SystemRoot ? join(env.SystemRoot, 'System32', 'reg.exe') : 'reg.exe';
    const out = execFileSyncFn(reg, [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId',
    ], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const progId = /ProgId\s+REG_SZ\s+(\S+)/i.exec(String(out))?.[1] ?? '';
    if (/^MSEdgeHTM/i.test(progId)) return 'edge';
    if (/^ChromeHTML/i.test(progId)) return 'chrome';
    if (/^(?:FirefoxURL|FirefoxHTML)/i.test(progId)) return 'firefox';
    return progId ? 'other' : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} url
 * @param {{ platform?: NodeJS.Platform, spawnFn?: typeof spawn, exists?: (p: string) => boolean, env?: NodeJS.ProcessEnv, defaultBrowser?: 'chrome'|'edge'|'firefox'|'other'|null }} [options]
 * @returns {Promise<{ ok: boolean, command: string | null, tried: string[] }>}
 */
export async function openBrowser(url, { platform = process.platform, spawnFn = spawn, exists = existsSync, env = process.env, defaultBrowser } = {}) {
  /** @type {{ cmd: string, args: string[], opts: Record<string, unknown> }[]} */
  const candidates = [];
  if (platform === 'win32') {
    const prefer = defaultBrowser !== undefined
      ? defaultBrowser
      : (exists === existsSync ? detectWindowsDefaultBrowser({ env }) : null);
    const exeOf = (/** @type {string} */ id) => WINDOWS_BROWSERS.find((b) => b.id === id)?.paths.find((p) => exists(p));
    const pushExe = (/** @type {string} */ id) => {
      const exe = exeOf(id);
      if (exe) candidates.push({ cmd: exe, args: [url], opts: {} });
    };
    const start = {
      cmd: env.ComSpec || 'cmd.exe',
      args: ['/d', '/c', 'start', '""', `"${url}"`],
      opts: { windowsVerbatimArguments: true, windowsHide: true },
    };
    if (prefer === 'chrome') {
      pushExe('chrome');
      candidates.push(start);
      pushExe('edge');
      pushExe('firefox');
    } else if (prefer === 'edge') {
      pushExe('edge');
      candidates.push(start);
      pushExe('chrome');
      pushExe('firefox');
    } else if (prefer === 'firefox') {
      pushExe('firefox');
      candidates.push(start);
      pushExe('chrome');
      pushExe('edge');
    } else if (prefer === 'other') {
      // The registered handler is the user's default browser; try it first.
      candidates.push(start);
      pushExe('chrome');
      pushExe('edge');
      pushExe('firefox');
    } else {
      // Unknown default (or a test double): keep the historical Chrome-first order.
      pushExe('chrome');
      candidates.push(start);
      pushExe('edge');
      pushExe('firefox');
    }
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
