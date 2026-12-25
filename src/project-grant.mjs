import { createHash, randomUUID } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { assertInsideWorkbench, WORKBENCH_ROOT, workbenchSettingsDir } from './config.mjs';
import { canResume, forgetGrants, hasGrants } from './remember-grant.mjs';
import { projectCopyInfo } from './project-copy.mjs';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isCopyId = (value) => typeof value === 'string' && /^review-[a-zA-Z0-9_-]{6}$/.test(value);
const hasProjectMarker = (folder) => ['film.html', '.openfilm/id', '.openfilm/media-links.json']
  .some((rel) => existsSync(join(folder, rel)));

function root() {
  return join(workbenchSettingsDir(), 'OpenFilmCut', hash(WORKBENCH_ROOT));
}
function local(name) {
  return assertInsideWorkbench({ data: root() }, join(root(), name));
}
export function projectGrantDir(id) {
  if (!isCopyId(id)) throw Error('无效的副本。');
  return local(id);
}

export function legacyProjectGrantDirs() {
  let entries;
  try { entries = readdirSync(root(), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isCopyId(entry.name)) continue;
    const dir = projectGrantDir(entry.name);
    if (!hasGrants(dir)) continue;
    let mtimeMs = 0;
    try { mtimeMs = statSync(join(dir, 'grants.db'), { throwIfNoEntry: false })?.mtimeMs ?? 0; } catch {}
    dirs.push({ dir, mtimeMs });
  }
  return dirs
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map((item) => item.dir);
}

export const workbenchGrantDir = () => local('global-v1');
export const workbenchBinding = () => hash(['OpenFilmCut/workbench-v1', WORKBENCH_ROOT]);
export const hasWorkbenchGrant = () => hasGrants(workbenchGrantDir()) || legacyProjectGrantDirs().length > 0;
export const canResumeWorkbenchGrant = () => canResume(workbenchGrantDir()) || legacyProjectGrantDirs().some((dir) => canResume(dir));

export function forgetWorkbenchGrant() {
  forgetGrants(workbenchGrantDir());
  rmSync(workbenchGrantDir(), { recursive: true, force: true });
  rmSync(local('last.json'), { force: true });
  let entries;
  try { entries = readdirSync(root(), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (entry.isDirectory() && isCopyId(entry.name)) {
      forgetGrants(projectGrantDir(entry.name));
    }
  }
}

// Stable project binding keyed by in-place project path (or legacy copy id),
// projectId, and previews flag — independent of file-list hashes.
export function projectBinding(folderOrId, projectId, previews) {
  if (typeof folderOrId !== 'string' || !folderOrId) throw Error('无效的工程路径。');
  if (isCopyId(folderOrId)) {
    return hash(['OpenFilmCut/v2', WORKBENCH_ROOT, folderOrId, projectId, Boolean(previews)]);
  }
  const folder = resolve(folderOrId);
  return hash(['OpenFilmCut/v2', WORKBENCH_ROOT, folder, projectId, Boolean(previews), basename(folder)]);
}

export function saveLastProject(record) {
  const temp = local(randomUUID() + '.tmp');
  mkdirSync(root(), { recursive: true });
  try {
    writeFileSync(temp, JSON.stringify(record), { flag: 'wx' });
    renameSync(temp, local('last.json'));
  } finally { rmSync(temp, { force: true }); }
}

function saved() {
  try { return JSON.parse(readFileSync(local('last.json'), 'utf8')); }
  catch { return null; }
}

export function lastProject() {
  try {
    const entry = saved();
    if (!entry || typeof entry.previews !== 'boolean'
        || (entry.autoApply !== undefined && typeof entry.autoApply !== 'boolean')) return null;
    const resumable = canResumeWorkbenchGrant()
      || (isCopyId(entry.id) && canResume(projectGrantDir(entry.id)));
    if (!resumable) return null;

    if (typeof entry.folder === 'string' && entry.folder) {
      const folder = resolve(entry.folder);
      if (!existsSync(folder) || !hasProjectMarker(folder)) return null;
      const idFile = assertInsideWorkbench({ data: folder }, join(folder, '.openfilm', 'id'));
      const projectId = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : entry.projectId;
      if (typeof projectId !== 'string' || !projectId) return null;
      if (projectBinding(folder, projectId, entry.previews) !== entry.binding) return null;
      return { ...entry, id: entry.id || folder, folder, name: basename(folder) };
    }

    if (isCopyId(entry.id)) {
      const { folder, name } = projectCopyInfo(entry.id);
      const idFile = assertInsideWorkbench({ data: folder }, join(folder, '.openfilm', 'id'));
      const projectId = readFileSync(idFile, 'utf8').trim();
      if (projectBinding(entry.id, projectId, entry.previews) !== entry.binding) return null;
      return { ...entry, folder, name };
    }

    return null;
  } catch { return null; }
}

export function forgetProject(id) {
  if (isCopyId(id)) forgetGrants(projectGrantDir(id));
  const current = saved();
  if (current && (current.id === id || current.folder === id)) {
    rmSync(local('last.json'), { force: true });
  }
}
