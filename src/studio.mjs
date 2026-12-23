// @ts-check
/**
 * The workbench's Studio process: is it up (and is it OURS), start it detached, ask it to open the editor, stop it.
 * Only ever talks to the Studio advertised in the workbench's own data/home/run.json and checks the home tag that
 * `/api/health` reports (SHA-256 of OPENFILM_HOME), so a Studio of the daily OpenFilm or another workbench is never
 * mistaken for this one and its process is never signalled.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertInsideWorkbench, WORKBENCH_ROOT } from './config.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The home tag Studio's `/api/health` reports: SHA-256 (hex) of OPENFILM_HOME as given to the process. */
export const homeTag = (home) => createHash('sha256').update(home).digest('hex');

/** What a Studio at `origin` says, or null when nothing (or something else) answers. */
export async function health(origin, ms = 1500) {
  try {
    const res = await fetch(`${origin}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(ms) });
    const said = await res.json();
    return said?.product === 'openfilm-studio' ? said : null;
  } catch {
    return null;
  }
}

export function readRun(home) {
  try {
    const run = JSON.parse(readFileSync(join(home, 'run.json'), 'utf8'));
    const validKey = (value) => typeof value === 'string' && value.length > 0;
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(run?.origin) || !new URL(run.origin).port) return null;
    if (!validKey(run.key) && !validKey(run.agentKey)) return null;
    if (run.key !== undefined && !validKey(run.key)) return null;
    if (run.agentKey !== undefined && !validKey(run.agentKey)) return null;
    return run;
  } catch {
    return null;
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Is the workbench's Studio running? `running` is true only when run.json's Studio answers AND its home tag is ours. */
export async function inspectStudio(paths) {
  assertInsideWorkbench(paths, join(paths.home, 'run.json'));
  const run = readRun(paths.home);
  if (!run) return { running: false, run: null, said: null, conflict: false, alive: [], stale: false };
  const said = await health(run.origin);
  const mine = Boolean(said && !said.app && typeof run.key === 'string' && run.key && said.home === homeTag(paths.home));
  if (mine) return { running: true, run, said, conflict: false, alive: [run.pid, run.supervisor].filter(pidAlive), stale: false };
  const alive = [run.pid, run.supervisor].filter(pidAlive);
  const conflict = Boolean(said && !mine);
  return { running: false, run, said, conflict, alive, stale: !said && alive.length === 0 };
}

/** Last `n` lines of a log file (missing file: empty string). */
export function tailLog(file, n = 15) {
  try {
    const lines = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
    return lines.slice(-n).join('\n');
  } catch {
    return '';
  }
}

async function waitForStudio({ child, paths, logFile, timeoutMs = 30_000 }) {
  let exited = /** @type {number | null} */ (null);
  child.once('exit', (code) => { exited = code ?? 1; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = readRun(paths.home);
    if (run && (run.pid === child.pid || run.supervisor === child.pid)) {
      const said = await health(run.origin);
      if (said && !said.app && said.home === homeTag(paths.home)) return run;
    }
    if (exited != null) {
      throw new Error(`OpenFilm Studio 启动失败（退出码 ${exited}）。\n日志末尾：\n${tailLog(logFile) || '（日志为空）'}`);
    }
    await sleep(250);
  }
  throw new Error(`OpenFilm Studio 在 ${Math.round(timeoutMs / 1000)} 秒内没有就绪。\n日志末尾：\n${tailLog(logFile) || '（日志为空）'}`);
}

/** Start Studio detached (OpenFilm's own supervisor, which keeps its worker alive) with the workbench's environment. */
export async function startStudio({ paths, env, openfilmDir, logFile, timeoutMs = 30_000 }) {
  const main = join(openfilmDir, 'studio', 'server', 'main.mjs');
  if (!existsSync(main)) throw new Error(`找不到 OpenFilm Studio 入口：${main}\n请确认已安装 OpenFilm 0.5.7 或 0.5.8，或设置 OPENFILM_DIR 指向其 openfilm 包目录。`);
  mkdirSync(paths.logs, { recursive: true });
  const fd = openSync(logFile, 'a');
  let child;
  try {
    child = spawn(process.execPath, [main], {
      env, cwd: WORKBENCH_ROOT, detached: true, stdio: ['ignore', fd, fd], windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
  child.unref();
  return waitForStudio({ child, paths, logFile, timeoutMs });
}

/** POST/GET to the Studio's API with its agentKey or launch key. */
export async function studioApi(run, route, { method = 'POST', body, timeout = 8000, key } = {}) {
  const authKey = key ?? run?.agentKey ?? run?.key;
  const res = await fetch(`${run.origin}${route}`, {
    method,
    headers: { 'x-studio-key': authKey, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  });
  const said = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(said?.error ? String(said.error) : `Studio answered ${res.status}`), { status: res.status });
  return said;
}

/** Ask Studio to show the project (or the last project / Projects window) and open the browser unless `now` is false. */
export function openInStudio(run, { path = null, now = true, waitForPage = false, key } = {}) {
  return studioApi(run, '/api/open', {
    ...(key !== undefined ? { key } : {}),
    body: { ...(path ? { path } : {}), fallback: 0, now: Boolean(now), ...(waitForPage ? { pages: 1 } : {}) },
  });
}

/** Whether the Studio at `origin` stops answering within `ms`. */
async function gone(origin, ms) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (!(await health(origin, 500))) return true;
    await sleep(200);
  }
  return false;
}

function cleanStaleRun(paths) {
  const run = readRun(paths.home);
  if (run && !pidAlive(run.pid) && !pidAlive(run.supervisor)) {
    rmSync(join(paths.home, 'run.json'), { force: true });
    return true;
  }
  return false;
}

/** Ask the authenticated workbench Studio to shut down when idle. */
export async function stopStudio(paths, { timeoutMs = 12_000 } = {}) {
  const st = await inspectStudio(paths);
  if (!st.running) {
    if (st.run && !st.conflict && st.alive.length === 0) cleanStaleRun(paths);
    return { stopped: false, forced: false, reason: st.conflict ? 'conflict' : st.alive.length ? 'starting' : 'not-running' };
  }
  const { run } = st;
  try {
    await studioApi(run, '/api/quit', { body: { whenIdle: true }, timeout: 5000 });
  } catch (error) {
    if (error?.status) return { stopped: false, forced: false, reason: error.status === 409 ? 'busy' : 'refused' };
    // The Studio can close the connection before the reply arrives.
  }
  if (await gone(run.origin, timeoutMs)) {
    cleanStaleRun(paths);
    return { stopped: true, forced: false };
  }
  return { stopped: false, forced: false, reason: 'still-running' };
}
