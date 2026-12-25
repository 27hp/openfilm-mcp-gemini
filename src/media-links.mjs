import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { assertInsideWorkbench, isInside, OPENFILM_DIR, WORKBENCH_ROOT } from './config.mjs';

export const MEDIA_LINKS = '.openfilm/media-links.json';
export const ASSET_PATTERN = /\.(?:mp4|mov|webm|m4v|mkv|avi|m4a|mp3|wav|ogg|flac|aac|webp|png|jpe?g|vtt)$/i;
const require = createRequire(import.meta.url);
const native = path => require(join(OPENFILM_DIR, path));
const key = name => process.platform === 'win32' ? name.toLowerCase() : name;
const sessions = join(WORKBENCH_ROOT, 'data', 'sessions');

// Check components from the root down. Never stat through a junction, device or UNC alias.
function localPath(path) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || /[\0-\x1f]/.test(path) || path.split(/[\\/]/).includes('..')) return false;
  if (process.platform !== 'win32') return true;
  return /^[a-z]:[\\/]/i.test(path) && !path.slice(2).includes(':')
    && !path.split(/[\\/]/).some(part => /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function checkedSource(path, directory, refs) {
  if (!localPath(path) || (!directory && !ASSET_PATTERN.test(path)) || isInside(sessions, path)
      || !refs.linkAllowed(path)) return null;
  try {
    path = resolve(path);
    let current = parse(path).root;
    let stat;
    for (const part of path.slice(current.length).split(sep)) {
      current = join(current, part);
      stat = lstatSync(current);
      if (stat.isSymbolicLink()) return null;
    }
    if (directory ? !stat.isDirectory() : !stat.isFile()) return null;
    const real = realpathSync.native(path);
    return localPath(real) && key(real) === key(path) && refs.linkAllowed(real) ? real : null;
  } catch { return null; }
}

function filmSources(folder, importing = false) {
  const film = assertInsideWorkbench({ data: folder }, join(folder, 'film.html'));
  const stat = lstatSync(film, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('工程中的「film.html」必须是普通文件，请恢复工程文件后重试。');
  const text = readFileSync(film, 'utf8');
  const { value } = native('plugins/film/lib/film-doc.mjs').readFilmFile(text);
  if (value) return value.tracks.flatMap(t => [...(t.clips ?? []), t.captions].map(c => c?.src).filter(Boolean));
  // A partial film may not yet have a stage or sections.
  return Array.from(text.matchAll(/<(?:video|audio|img|track|source)\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi), m => {
    const path = m[1].split(/[?#]/)[0];
    try { return decodeURIComponent(path); } catch { return path; }
  });
}

// Resolve exactly one filesystem link. A junction only delegates the individual
// files used by the film, never its whole tree or any future children.
export function sourceMediaLinks(folder) {
  const refs = native('src/media-links.mjs');
  const entries = [];
  let used;
  function add(name, to) {
    entries.push({ name, to, directory: false, added: Date.now() });
  }
  function hardlink(name, file) {
    const real = checkedSource(file, false, refs);
    if (!real) return false;
    add(name, real);
    return true;
  }
  function symlink(rel) {
    used ??= new Map(filmSources(folder, true).map(src => {
      const name = src.replace(/\\/g, '/').replace(/^\.?\//, '');
      return [key(name), name];
    }));
    const prefix = key(rel);
    let target;
    for (const [id, src] of used) {
      if (id !== prefix && !id.startsWith(prefix + '/')) continue;
      const tail = src.slice(rel.length);
      const name = rel + tail;
      const fail = reason => {
        throw Error('工程中的「' + name + '」经过符号链接或目录联接，' + reason +
          '。请在 OpenFilm 桌面版中重新关联并授权原素材，或将实际文件复制到工程后重试。');
      };
      if (!ASSET_PATTERN.test(name)) fail('不支持该文件扩展名');
      if (name.split('/').some(part => !part || part.startsWith('.') || part.includes(':'))) fail('引用路径不安全');
      if (!target) {
        const file = join(folder, rel);
        let raw;
        try { raw = readlinkSync(file); } catch { fail('链接已失效或无法读取'); }
        if (/^[\\/]{2}/.test(raw) || (!isAbsolute(raw) && /^[a-z]:/i.test(raw))) fail('不允许网络或设备路径');
        target = resolve(dirname(file), raw);
      }
      const path = tail ? join(target, tail.slice(1)) : target;
      if (!localPath(path) || isInside(sessions, path)) fail('目标路径不安全或位于工作台副本中');
      if (!refs.linkAllowed(path)) fail('目标尚未获得 OpenFilm 桌面版外链授权');
      const real = checkedSource(path, false, refs);
      if (!real) fail('目标已失效、类型不支持或包含嵌套链接');
      add(name, real);
    }
  }
  return { entries, hardlink, symlink };
}

// Physical names stay local to readers. Use the installed OpenFilm's alias matching and
// machine-local permission checks; a project manifest alone never grants file access.
export function projectMedia(folder, { forListing = false } = {}) {
  const manifest = assertInsideWorkbench({ data: folder }, join(folder, MEDIA_LINKS));
  const stat = lstatSync(manifest, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw Error('素材外链清单必须为独立文件。');
  const refs = stat && native('src/media-links.mjs');
  const raw = refs ? refs.mediaReferences(folder) : [];
  const entries = [];
  const byName = new Map();
  function local(name) {
    const file = assertInsideWorkbench({ data: folder }, join(folder, name));
    const st = lstatSync(file, { throwIfNoEntry: false });
    return st?.isFile() && !st.isSymbolicLink() ? file : null;
  }
  function add(entry, name, source, directory) {
    if (byName.has(key(name)) || !localPath(join(folder, name)) || (!directory && !ASSET_PATTERN.test(name))) return;
    const alias = assertInsideWorkbench({ data: folder }, join(folder, name));
    const restored = lstatSync(alias, { throwIfNoEntry: false });
    if (restored && !(directory && restored.isDirectory())) return;
    const real = checkedSource(source, directory, refs);
    if (!real || refs.mediaReference(folder, alias)?.entry.name !== entry.name) return;
    if (!restored && refs.referenceSource(folder, alias) !== real) return;
    if (directory) {
      // Snapshot directory aliases as individual native file aliases. Never delegate the
      // whole folder (including non-media and future files) to an isolated Studio.
      if (name.split('/').length > 9) return;
      let children;
      try { children = readdirSync(real, { withFileTypes: true }); } catch { return; }
      for (const child of children) {
        if (child.name.startsWith('.') || !(child.isDirectory() || child.isFile())) continue;
        add(entry, name + '/' + child.name, join(real, child.name), child.isDirectory());
      }
      return;
    }
    entries.push({ name, to: real, directory: false, added: entry.added });
    byName.set(key(name), real);
  }
  for (const ref of raw) {
    // Never let Studio recursively walk an unsafe raw alias during a desktop update.
    if (forListing && refs.linkAllowed(ref.to) && (!localPath(ref.to)
        || (ref.directory && !checkedSource(ref.to, true, refs)))) {
      throw Error('请先在工作台重新核对外链素材清单。');
    }
    add(ref, ref.name, ref.to, ref.directory);
  }
  if (raw.length) {
    for (const src of filmSources(folder)) {
      const name = src.replace(/\\/g, '/').replace(/^\.?\//, '');
      if (!key(name).startsWith('assets/') || byName.has(key(name)) || name.split('/').includes('..')) continue;
      const match = refs.mediaReference(folder, join(folder, name));
      if (match && !local(name)) {
        const reason = !localPath(match.entry.to) ? '路径不安全'
          : !refs.linkAllowed(match.entry.to) ? '尚未在本机授权' : '不存在或无法安全读取';
        throw Error('外链素材「' + name + '」' + reason + '，请在 OpenFilm 中重新关联。');
      }
    }
  }
  return {
    entries,
    has: name => byName.has(key(name)),
    resolve(name) {
      if (typeof name !== 'string' || isAbsolute(name) || name.split(/[\\/]/).includes('..')) return null;
      const file = local(name);
      if (file) return file;
      const target = byName.get(key(name));
      return target ? checkedSource(target, false, refs) : null;
    },
  };
}

function writeChanged(path, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw Error('外链配置文件类型异常。');
  if (stat && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

// Only the isolated copy's home is written, never the user's OpenFilm links.json.
export function syncProjectMedia(folder, paths, { normalize = false, imported = [] } = {}) {
  if (dirname(paths.data) !== sessions || dirname(folder) !== paths.library) throw Error('仅能同步独立副本的素材外链。');
  const manifest = assertInsideWorkbench(paths, join(folder, MEDIA_LINKS));
  const permissions = assertInsideWorkbench(paths, join(paths.home, 'links.json'));
  if (imported.length) {
    // Physical source files take precedence over stale native aliases.
    const existing = native('src/media-links.mjs').mediaReferences(folder);
    writeChanged(manifest, [...imported, ...existing]);
  }
  if (!lstatSync(manifest, { throwIfNoEntry: false }) && !lstatSync(permissions, { throwIfNoEntry: false })) return [];
  const { entries, has } = projectMedia(folder);
  for (const { name } of imported) {
    if (!has(name)) throw Error('工程中的「' + name + '」外链已失效，请在 OpenFilm 中重新关联并授权后重试。');
  }
  for (const { name } of entries) {
    mkdirSync(assertInsideWorkbench({ data: folder }, dirname(join(folder, name))), { recursive: true });
  }
  if (normalize && lstatSync(manifest, { throwIfNoEntry: false })) writeChanged(manifest, entries);
  writeChanged(permissions, { places: [...new Set(entries.map(e => e.to))].sort() });
  return entries;
}

export async function listProjectFiles(project, listFiles) {
  const media = projectMedia(project, { forListing: true });
  const { files, pages, others } = await listFiles(project);
  // listFiles skips aliases whose parent folder has not yet been created.
  const seen = new Set(files.map(f => key(f.path)));
  for (const { name, added } of media.entries) {
    if (seen.has(key(name))) continue;
    const kind = native('studio/server/files.mjs').kindOf(name);
    files.push({ path: name, kind, added });
  }
  return { listing: { files, pages, others }, media };
}
