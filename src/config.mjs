// @ts-check
/**
 * Where everything lives and how the workbench's own OpenFilm environment is built.
 *
 * The workbench keeps ALL of its state in one data folder (default: <workbench>/data, override with
 * OPENFILM_WORKBENCH_DATA): its own OpenFilm home (settings, prefs, run.json), project library, Skills, Saved,
 * exports and trash. Only an explicit desktop handoff reads the daily run registration and asks that app to open
 * the selected folder. The workbench never installs its plugin into the desktop app.
 */
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKBENCH_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function oidcRuntimeEntry(file = 'index.js') {
  const bundled = join(WORKBENCH_ROOT, 'runtime/oidc/node_modules/oidc-provider/lib');
  const legacy = join(WORKBENCH_ROOT, 'tests/.tmp/oidc-runtime/node_modules/oidc-provider/lib');
  return join(existsSync(join(bundled, 'index.js')) ? bundled : legacy, file);
}

export function isSupportedHostPlatform(platform = process.platform) {
  return platform === 'win32' || platform === 'darwin';
}

function registryOpenfilmInstallDirs({
  exec = execFileSync,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') return [];
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const found = [];
  for (const root of roots) {
    try {
      const text = exec('reg.exe', ['query', root, '/s'], { encoding: 'utf8', windowsHide: true });
      let keyName = '';
      let displayName = '';
      let installLocation = '';
      const flush = () => {
        if (/openfilm/i.test(`${keyName}\n${displayName}`) && installLocation) found.push(installLocation);
        displayName = '';
        installLocation = '';
      };
      for (const rawLine of String(text).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (/^HKEY_/i.test(line)) { flush(); keyName = line; continue; }
        const display = line.match(/^DisplayName\s+REG_SZ\s+(.+)/i);
        const install = line.match(/^InstallLocation\s+REG_(?:EXPAND_)?SZ\s+(.+)/i);
        if (display) displayName = display[1].trim();
        if (install) {
          installLocation = install[1].trim().replace(/%([^%]+)%/g, (_, name) => env[name] ?? `%${name}%`);
        }
      }
      flush();
    } catch { /* registry access is optional */ }
  }
  return found;
}

function openfilmPackageCandidates(installDir) {
  if (!installDir) return [];
  const value = String(installDir).trim().replace(/[\\/]$/, '');
  if (!value) return [];
  return /[\\/]resources[\\/]app\.asar\.unpacked[\\/]node_modules[\\/]openfilm$/i.test(value)
    ? [value]
    : [join(value, 'resources/app.asar.unpacked/node_modules/openfilm')];
}

export function defaultOpenfilmDir({
  platform = process.platform,
  home = homedir(),
  exists = existsSync,
  env = process.env,
  registryInstallDirs,
  registryExec = execFileSync,
} = {}) {
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/OpenFilm.app/Contents/Resources/app.asar.unpacked/node_modules/openfilm',
      home ? join(home, 'Applications/OpenFilm.app/Contents/Resources/app.asar.unpacked/node_modules/openfilm') : '',
    ].filter(Boolean);
    return candidates.find((p) => exists(p)) ?? candidates[0];
  }
  if (platform === 'win32') {
    const explicit = env.OPENFILM_DIR ? [env.OPENFILM_DIR] : [];
    if (explicit.length) return explicit[0];
    const registry = registryInstallDirs ?? registryOpenfilmInstallDirs({ exec: registryExec, env, platform });
    const candidates = [
      ...explicit,
      ...registry.flatMap(openfilmPackageCandidates),
      env.ProgramW6432 ? join(env.ProgramW6432, 'OpenFilm/resources/app.asar.unpacked/node_modules/openfilm') : '',
      env.ProgramFiles ? join(env.ProgramFiles, 'OpenFilm/resources/app.asar.unpacked/node_modules/openfilm') : '',
      env['ProgramFiles(x86)'] ? join(env['ProgramFiles(x86)'], 'OpenFilm/resources/app.asar.unpacked/node_modules/openfilm') : '',
      'C:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm',
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm') : '',
    ].filter(Boolean);
    return candidates.find((p) => exists(p)) ?? candidates[0] ?? 'C:/Program Files/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm';
  }
  return '/opt/OpenFilm/resources/app.asar.unpacked/node_modules/openfilm';
}

export function workbenchSettingsDir({
  platform = process.platform,
  env = process.env,
  home = homedir(),
} = {}) {
  if (platform === 'win32') {
    if (!isAbsolute(env.LOCALAPPDATA ?? '')) throw Error('需要 Windows 本机用户账户。');
    return join(env.LOCALAPPDATA, 'OpenFilmAIWorkbench');
  }
  if (platform === 'darwin') {
    if (!isAbsolute(home ?? '')) throw Error('需要 macOS 本机用户账户。');
    return join(home, 'Library', 'Application Support', 'OpenFilmAIWorkbench');
  }
  throw Error('需要 Windows 或 macOS 本机用户账户。');
}

export const DEFAULT_OPENFILM_DIR = defaultOpenfilmDir();
/** The installed OpenFilm package the workbench was built and tested against (overridable for tests / other installs). */
export const OPENFILM_DIR = resolve(process.env.OPENFILM_DIR || DEFAULT_OPENFILM_DIR);
export const SUPPORTED_OPENFILM_VERSIONS = Object.freeze(['0.5.7', '0.5.8']);
/** Fixed first choice, so the editor's localStorage (the undo record) stays on one origin. */
export const DEFAULT_PORT = 4797;
export const PLUGIN_NAME = 'web-ai-bridge';
export const PLUGIN_UID = 'local/web-ai-bridge';

/** `C:/Program Files/OpenFilm/resources` for the default install. */
export function resourcesDir(openfilmDir = OPENFILM_DIR) {
  return resolve(openfilmDir, '..', '..', '..');
}

export function readOpenfilmVersion(openfilmDir = OPENFILM_DIR) {
  try {
    const pkg = JSON.parse(readFileSync(join(openfilmDir, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

/** Every folder the workbench owns. All of them are under `data` (one folder to back up, move or delete). */
export function dataPaths(dataDir = process.env.OPENFILM_WORKBENCH_DATA || join(WORKBENCH_ROOT, 'data')) {
  const data = resolve(dataDir);
  return {
    data,
    home: join(data, 'home'),
    library: join(data, 'Projects'),
    skills: join(data, 'Skills'),
    saved: join(data, 'Saved'),
    exports: join(data, 'exports'),
    trash: join(data, 'trash'),
    logs: join(data, 'logs'),
  };
}

/** Whether `child` is `parent` or inside it (both absolute). Used before any write/delete the launcher does. */
export function isInside(parent, child) {
  const p = resolve(parent);
  const c = resolve(child);
  const rel = relative(p, c);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function assertInsideWorkbench(paths, target, what = '路径') {
  if (!isInside(paths.data, target)) {
    throw new Error(`${what}不在工作台数据目录内，已拒绝操作：${target}`);
  }
  const absolute = resolve(target);
  for (let path = absolute; ; path = dirname(path)) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      const error = new Error(`${what}经过符号链接或目录联接，已拒绝操作：${target}`);
      error.linkPath = path;
      throw error;
    }
    if (dirname(path) === path) break;
  }
  return absolute;
}

/** Runtime pieces shipped inside the installed OpenFilm (`resources/runtime` on Windows, `Contents/Resources/runtime` on macOS). */
export function runtimes(openfilmDir = OPENFILM_DIR, {
  platform = process.platform,
  exists = existsSync,
  isDir = (p) => existsSync(p) && statSync(p).isDirectory(),
} = {}) {
  const resources = resourcesDir(openfilmDir);
  const runtime = join(resources, 'runtime');
  const exe = platform === 'win32' ? '.exe' : '';
  const nodeCandidates = [
    join(runtime, 'node', `node${exe}`),
    join(runtime, 'node', 'bin', `node${exe}`),
  ];
  const node = nodeCandidates.find((p) => exists(p)) ?? null;
  const ffmpegCandidates = [
    join(runtime, 'ffmpeg'),
    join(runtime, 'ffmpeg', 'bin'),
  ];
  const ffmpegDir = ffmpegCandidates.find((dir) => exists(join(dir, `ffmpeg${exe}`)) && exists(join(dir, `ffprobe${exe}`))) ?? null;
  const playwright = join(runtime, 'ms-playwright');
  return {
    resources,
    runtime,
    node,
    ffmpegDir,
    playwrightDir: isDir(playwright) ? playwright : null,
  };
}

/**
 * The environment for the workbench's Studio and the `openfilm` CLI run against it.
 * Starts from the user's environment with every OPENFILM_* variable removed, then sets the workbench's own paths:
 * nothing of a daily OpenFilm (or another workbench data folder) can leak in through inherited variables.
 */
export function buildEnv({ data, port, openfilmDir = OPENFILM_DIR, base = process.env } = {}) {
  if (!data) throw new Error('buildEnv needs the workbench data paths');
  /** @type {Record<string, string | undefined>} */
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (/^(OPENFILM_|WEB_AI_WORKBENCH_ROOT$)/i.test(k)) continue;
    env[k] = v;
  }
  const p = typeof data === 'string' ? dataPaths(data) : data;
  env.WEB_AI_WORKBENCH_ROOT = WORKBENCH_ROOT;
  env.OPENFILM_HOME = p.home;
  env.OPENFILM_SHARED_HOME = p.home;
  env.OPENFILM_LIBRARY = p.library;
  env.OPENFILM_SKILLS = p.skills;
  env.OPENFILM_SAVED = p.saved;
  env.OPENFILM_EXPORTS = p.exports;
  env.OPENFILM_TRASH_DIR = p.trash;
  env.OPENFILM_STUDIO_PORT = String(port ?? DEFAULT_PORT);
  env.OPENFILM_NO_BROWSER = '1';
  env.OPENFILM_NO_STATS = '1';
  env.OPENFILM_NO_UPDATE_CHECK = '1';

  const rt = runtimes(openfilmDir);
  const pathParts = [];
  if (rt.ffmpegDir) pathParts.push(rt.ffmpegDir);
  if (rt.node) pathParts.push(dirname(rt.node));
  if (env.PATH) pathParts.push(env.PATH);
  if (pathParts.length) env.PATH = pathParts.join(delimiter);
  if (rt.node) env.OPENFILM_NODE = rt.node;
  if (rt.playwrightDir) env.PLAYWRIGHT_BROWSERS_PATH = rt.playwrightDir;
  return env;
}

/** The plugin source shipped inside the workbench folder. */
export const PLUGIN_SOURCE = join(WORKBENCH_ROOT, 'plugin', PLUGIN_NAME);

export { sep };
