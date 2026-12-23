import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assertInsideWorkbench, DEFAULT_OPENFILM_DIR, OPENFILM_DIR, resourcesDir, WORKBENCH_ROOT } from './config.mjs';
import { health, homeTag, pidAlive, readRun } from './studio.mjs';

export function resolveDesktopAppTarget({
  platform = process.platform,
  openfilmDir = OPENFILM_DIR || DEFAULT_OPENFILM_DIR,
  home = homedir(),
  statFn = (p) => lstatSync(p, { throwIfNoEntry: false }),
} = {}) {
  if (platform === 'win32') {
    const install = dirname(resourcesDir(openfilmDir));
    const executable = join(install, 'OpenFilm.exe');
    assertInsideWorkbench({ data: install }, executable);
    const st = statFn(executable);
    if (!st || st.isSymbolicLink() || !st.isFile()) return null;
    return { platform: 'win32', executable, cwd: install };
  }
  if (platform === 'darwin') {
    const derivedBundle = resolve(resourcesDir(openfilmDir), '..', '..');
    const candidates = [
      derivedBundle.toLowerCase().endsWith('.app') ? derivedBundle : '',
      '/Applications/OpenFilm.app',
      home ? join(home, 'Applications', 'OpenFilm.app') : '',
    ].filter(Boolean);
    for (const bundle of candidates) {
      const st = statFn(bundle);
      const macosDir = statFn(join(bundle, 'Contents', 'MacOS'));
      if (st && !st.isSymbolicLink() && st.isDirectory() && macosDir && macosDir.isDirectory()) {
        return { platform: 'darwin', bundle };
      }
    }
    return null;
  }
  return null;
}

function launchDesktop() {
  if (process.env.OPENFILM_DESKTOP_HOME) return false;
  const target = resolveDesktopAppTarget();
  if (!target) return false;
  if (target.platform === 'win32') {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|PUBLIC|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i.test(name)));
    return new Promise((resolveLaunch) => {
      const child = spawn(target.executable, [], { cwd: target.cwd, env, detached: true, shell: false, stdio: 'ignore' });
      child.once('error', () => resolveLaunch(false));
      child.once('spawn', () => { child.unref(); resolveLaunch(true); });
    });
  }
  if (target.platform === 'darwin') {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(HOME|USER|LOGNAME|PATH|TMPDIR|LANG|LC_ALL|SHELL|XPC_FLAGS|XPC_SERVICE_NAME|__CF_USER_TEXT_ENCODING)$/i.test(name)));
    return new Promise((resolveLaunch) => {
      const child = spawn('/usr/bin/open', ['-a', target.bundle], { env, detached: true, shell: false, stdio: 'ignore' });
      child.once('error', () => resolveLaunch(false));
      child.once('spawn', () => { child.unref(); resolveLaunch(true); });
    });
  }
  return false;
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
