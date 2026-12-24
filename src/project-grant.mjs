import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {assertInsideWorkbench,WORKBENCH_ROOT,workbenchSettingsDir} from './config.mjs';
import {canResume,forgetGrants,hasGrants} from './remember-grant.mjs';
import {projectCopyInfo} from './project-copy.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function root() {
  return join(workbenchSettingsDir(),'OpenFilmCut',hash(WORKBENCH_ROOT));
}
function local(name) {
  return assertInsideWorkbench({data:root()},join(root(),name));
}
export function projectGrantDir(id) {
  if (!/^review-[a-zA-Z0-9_-]{6}$/.test(id)) throw Error('无效的副本。');
  return local(id);
}

export const workbenchGrantDir = () => local('global-v1');
export const workbenchBinding = () => hash(['OpenFilmCut/workbench-v1',WORKBENCH_ROOT]);
export const hasWorkbenchGrant = () => hasGrants(workbenchGrantDir());
export const canResumeWorkbenchGrant = () => canResume(workbenchGrantDir());

export function forgetWorkbenchGrant() {
  forgetGrants(workbenchGrantDir());
  rmSync(workbenchGrantDir(),{recursive:true,force:true});
  rmSync(local('last.json'),{force:true});
  let entries;
  try { entries=readdirSync(root(),{withFileTypes:true}); }
  catch (error) { if (error.code==='ENOENT') return; throw error; }
  for (const entry of entries) {
    if (entry.isDirectory() && /^review-[a-zA-Z0-9_-]{6}$/.test(entry.name))
      forgetGrants(projectGrantDir(entry.name));
  }
}

// Keep the per-copy fingerprint for validating the last project and legacy grants.
// Pin against the initial copy baseline so AI-authored scene/MG code pages or
// Desktop caption edits in the isolated copy never invalidate remembered grants.
export function projectBinding(id,projectId,previews) {
  const {files,baseline,name}=projectCopyInfo(id);
  const pinned = Array.isArray(baseline) ? baseline : files;
  return hash(['OpenFilmCut/v1',WORKBENCH_ROOT,id,projectId,name,previews,
    pinned.filter(f=>f.rel!=='film.html')]);
}

export function saveLastProject(record) {
  const temp=local(randomUUID()+'.tmp');
  mkdirSync(root(),{recursive:true});
  try {
    writeFileSync(temp,JSON.stringify(record),{flag:'wx'});
    renameSync(temp,local('last.json'));
  } finally { rmSync(temp,{force:true}); }
}

function saved() {
  try { return JSON.parse(readFileSync(local('last.json'),'utf8')); }
  catch { return null; }
}

export function lastProject() {
  try {
    const entry=saved();
    if (!entry || typeof entry.previews!=='boolean' ||
        (entry.autoApply !== undefined && typeof entry.autoApply !== 'boolean') ||
        !(canResumeWorkbenchGrant() || canResume(projectGrantDir(entry.id)))) return null;
    const {folder,name}=projectCopyInfo(entry.id);
    const file=assertInsideWorkbench({data:folder},join(folder,'.openfilm','id'));
    const projectId=readFileSync(file,'utf8').trim();
    if (projectBinding(entry.id,projectId,entry.previews)!==entry.binding) return null;
    return {...entry,name};
  } catch { return null; }
}

export function forgetProject(id) {
  forgetGrants(projectGrantDir(id));
  if (saved()?.id===id) rmSync(local('last.json'),{force:true});
}
