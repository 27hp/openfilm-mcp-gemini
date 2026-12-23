import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertInsideWorkbench, DEFAULT_OPENFILM_DIR, resourcesDir, WORKBENCH_ROOT } from './config.mjs';
import { health, homeTag, pidAlive, readRun } from './studio.mjs';

const install = dirname(resourcesDir(DEFAULT_OPENFILM_DIR));
const executable = join(install, 'OpenFilm.exe');

function launchDesktop() {
  if (process.platform !== 'win32' || process.env.OPENFILM_DESKTOP_HOME) return false;
  assertInsideWorkbench({ data: install }, executable);
  if (!lstatSync(executable).isFile()) return false;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|PUBLIC|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i.test(name)));
  return new Promise((resolveLaunch) => {
    const child = spawn(executable, [], { cwd: install, env, detached: true, shell: false, stdio: 'ignore' });
    child.once('error', () => resolveLaunch(false));
    child.once('spawn', () => { child.unref(); resolveLaunch(true); });
  });
}

function dailyHome() {
  if (process.env.OPENFILM_DESKTOP_HOME) {
    if (process.env.OPENFILM_DESKTOP_HOME === 'none') throw new Error('desktop disabled');
    const isolated = assertInsideWorkbench({ data: join(WORKBENCH_ROOT, 'tests', '.tmp') }, resolve(process.env.OPENFILM_DESKTOP_HOME));
    assertInsideWorkbench({ data: isolated }, join(isolated, 'run.json'));
    return isolated;
  }
  const home = resolve(homedir(), '.openfilm');
  assertInsideWorkbench({ data: home }, join(home, 'run.json'));
  return home;
}

// Keep discovery and startup testable without starting the installed desktop app.
export function createDesktopFinder({ getHome = dailyHome, read = readRun, probe = health, isAlive = pidAlive,
  start = launchDesktop, wait = delay, now = Date.now } = {}) {
  let pending;

  async function discover(home) {
    const run = read(home);
    if (!run || !isAlive(run.pid)) return { run: null, live: false };
    const said = await probe(run.origin, 1200);
    if (said?.app !== true || said.home !== homeTag(home)) return { run: null, live: true };
    const current = read(home);
    return {
      run: current?.pid === run.pid && current.origin === run.origin
        && current.key === run.key && current.agentKey === run.agentKey ? current : null,
      live: true,
    };
  }

  async function openOrWait(home) {
    const found = await discover(home);
    if (found.run) return found.run;
    // A process with a live run registration may still be starting. Avoid spawning over it.
    if (!found.live && !await start()) return null;
    const deadline = now() + 20_000;
    do {
      await wait(250);
      const { run } = await discover(home);
      if (run) return run;
    } while (now() < deadline);
    return null;
  }

  return async function desktopStudio({ launch = false } = {}) {
    try {
      const home = getHome();
      if (launch !== true) return (await discover(home)).run;
      pending ??= openOrWait(home).finally(() => { pending = undefined; });
      return await pending;
    } catch {
      return null;
    }
  };
}

export const desktopStudio = createDesktopFinder();
