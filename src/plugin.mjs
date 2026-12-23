// @ts-check
/**
 * The workbench-only Web AI Bridge plugin: copied from <workbench>/plugin/web-ai-bridge into the workbench's own
 * Skills folder (OPENFILM_SKILLS) and allowed to run in the workbench's own shared prefs (OPENFILM_SHARED_HOME) —
 * never into Videos\OpenFilm\Skills or the daily ~/.openfilm.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PLUGIN_NAME, PLUGIN_SOURCE, PLUGIN_UID, assertInsideWorkbench } from './config.mjs';

/** A content hash of every file in a folder (relative paths + SHA-1), independent of mtimes. */
export function treeHash(dir) {
  /** @type {string[]} */
  const files = [];
  const walk = (/** @type {string} */ d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const rel = relative(dir, full).split('\\').join('/');
        files.push(`${rel}:${createHash('sha1').update(readFileSync(full)).digest('hex')}`);
      }
    }
  };
  walk(dir);
  return createHash('sha1').update(files.sort().join('\n')).digest('hex');
}

/** Copy the plugin into the workbench's Skills folder when its content changed. */
export function syncPlugin(paths, source = PLUGIN_SOURCE) {
  if (!existsSync(source)) throw new Error(`找不到工作台插件源码：${source}`);
  const target = assertInsideWorkbench(paths, join(paths.skills, PLUGIN_NAME), '插件安装目录');
  mkdirSync(paths.skills, { recursive: true });
  const hash = treeHash(source);
  const current = existsSync(target) ? treeHash(target) : null;
  const changed = current !== hash;
  if (changed) {
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true });
  }
  return { target, changed, hash };
}

/**
 * Let the workbench's plugin run without a manual "allow" click: the same shared prefs entry the Community window's
 * switch writes (`pluginRuns: ["local/web-ai-bridge"]`), in the workbench's own prefs.json only. Other keys and other
 * allowed plugins are preserved.
 */
export function ensurePluginAllowed(paths) {
  const file = assertInsideWorkbench(paths, join(paths.home, 'prefs.json'), '插件授权文件');
  mkdirSync(paths.home, { recursive: true });
  /** @type {Record<string, any>} */
  let prefs = {};
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) prefs = raw;
  } catch { /* none yet */ }
  const runs = Array.isArray(prefs.pluginRuns) ? prefs.pluginRuns.filter((/** @type {unknown} */ x) => typeof x === 'string') : [];
  if (runs.includes(PLUGIN_UID)) return { changed: false, file };
  prefs.pluginRuns = [...new Set([...runs, PLUGIN_UID])].sort();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(prefs, null, 2)}\n`);
  renameSync(tmp, file);
  return { changed: true, file };
}

/** What the workbench's own data says about the plugin (for `status` / `doctor`). */
export function pluginState(paths) {
  const target = join(paths.skills, PLUGIN_NAME);
  const installed = existsSync(join(target, 'plugin.json')) && existsSync(join(target, 'ui.js'));
  let allowed = false;
  try {
    const prefs = JSON.parse(readFileSync(join(paths.home, 'prefs.json'), 'utf8'));
    allowed = Array.isArray(prefs?.pluginRuns) && prefs.pluginRuns.includes(PLUGIN_UID);
  } catch { /* not yet */ }
  return { installed, allowed, target };
}
