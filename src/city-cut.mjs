import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { isInside, OPENFILM_DIR, WORKBENCH_ROOT, runtimes } from './config.mjs';
import { MEDIA_LINKS } from './media-links.mjs';
import { cleanupProjectCopies, prepareProjectCopyAsync, processStartedAt, projectCopyInfo, sessionRoot } from './project-copy.mjs';
import { lastProject, canResumeWorkbenchGrant } from './project-grant.mjs';
import { serve } from './gemini-assistant.mjs';
import { projectController } from './project-assistant.mjs';
import { inspectStudio, pidAlive, stopStudio } from './studio.mjs';
import { openBrowser } from './browser.mjs';

const run = promisify(execFile);

async function defaultProjectsDir() {
  try {
    const loc = await import(pathToFileURL(join(OPENFILM_DIR, 'src/locations.mjs')).href);
    const dir = loc.libraryRoot?.();
    return typeof dir === 'string' && existsSync(dir) ? dir : '';
  } catch {
    return '';
  }
}

const hasProjectMarker = folder => ['film.html', '.openfilm/id', MEDIA_LINKS].some(rel => existsSync(join(folder, rel)));

function scanProjects(root) {
  if (!root || !existsSync(root)) return [];
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folder = join(root, entry.name);
    if (!hasProjectMarker(folder)) continue;
    let modifiedAt = 0;
    try {
      const filmStat = statSync(join(folder, 'film.html'), { throwIfNoEntry: false });
      modifiedAt = filmStat?.mtimeMs || statSync(folder).mtimeMs || 0;
    } catch {}
    projects.push({ name: entry.name, path: folder, modifiedAt });
  }
  return projects
    .sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name))
    .slice(0, 12);
}

async function chooseFolder(initialDir = '') {
  const startAt = (typeof initialDir === 'string' && initialDir && existsSync(initialDir))
    ? initialDir
    : await defaultProjectsDir();
  if (process.platform === 'darwin') {
    const appleScript = [
      'set startAt to system attribute "OPENFILM_PICK_AT"',
      'try',
      '  if startAt is not "" then',
      '    set picked to choose folder with prompt "OpenFilm - 请选择工程文件夹" default location (POSIX file startAt)',
      '  else',
      '    set picked to choose folder with prompt "OpenFilm - 请选择工程文件夹"',
      '  end if',
      '  return POSIX path of picked',
      'on error number -128',
      '  return ""',
      'end try',
    ].join('\n');
    try {
      const { stdout } = await run('/usr/bin/osascript', ['-e', appleScript], {
        encoding: 'utf8',
        env: { ...process.env, OPENFILM_PICK_AT: startAt },
      });
      const trimmed = stdout.trim();
      return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
    } catch {
      return '';
    }
  }
  const script = [
    "$ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    "$dialog.Title = 'OpenFilm - 选择工程文件夹（可在顶部地址栏直接输入或粘贴路径）'",
    '$dialog.ValidateNames = $false',
    '$dialog.CheckFileExists = $false',
    '$dialog.CheckPathExists = $true',
    "$dialog.Filter = 'OpenFilm 工程文件夹或 film.html|*.*'",
    "$dialog.FileName = '选择当前文件夹'",
    'if ($env:OPENFILM_PICK_AT -and (Test-Path -LiteralPath $env:OPENFILM_PICK_AT -PathType Container)) { $dialog.InitialDirectory = $env:OPENFILM_PICK_AT }',
    '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
    'try {',
    '  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {',
    '    $picked = $dialog.FileName',
    '    if (Test-Path -LiteralPath $picked -PathType Container) { [Console]::Write($picked) }',
    '    else { [Console]::Write([System.IO.Path]::GetDirectoryName($picked)) }',
    '  }',
    '} finally { $dialog.Dispose(); $owner.Dispose() }',
  ].join('\n');
  const {stdout} = await run(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-STA','-Command',script], {
      windowsHide:false,
      encoding:'utf8',
      env:{...process.env, OPENFILM_PICK_AT: startAt},
    });
  return stdout.trim();
}

export function resolveProjectTarget(rawInput) {
  if (typeof rawInput !== 'string') throw Error('请输入工程文件夹路径。');
  let cleaned = rawInput.trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(cleaned)) {
    try { cleaned = fileURLToPath(cleaned); }
    catch { throw Error('无法解析该 file:// 路径，请直接粘贴本地文件夹路径。'); }
  }
  if (!cleaned || !isAbsolute(cleaned)) {
    throw Error('请输入完整的本地工程文件夹绝对路径（例如 D:\\Projects\\我的工程 或 /Users/你的用户名/Movies/OpenFilm/Projects/我的工程）。');
  }
  let target = resolve(cleaned);
  const st = statSync(target, { throwIfNoEntry: false });
  if (!st) throw Error('未找到该路径，请检查文件夹地址是否正确。');
  if (st.isFile()) {
    if (['id', basename(MEDIA_LINKS)].includes(basename(target).toLowerCase()) && basename(dirname(target)).toLowerCase() === '.openfilm') {
      target = dirname(dirname(target));
    } else {
      target = dirname(target);
    }
  } else if (!st.isDirectory()) {
    throw Error('所填路径不是有效的工程文件夹。');
  }
  // If the user copied an existing workbench copy path (e.g. from OpenFilm Desktop's "Show in Explorer"),
  // recognize `data/sessions/review-xxxxxx/...` and reuse that copy directly instead of failing!
  if (isInside(sessionRoot, target) && resolve(target) !== resolve(sessionRoot)) {
    const seg = relative(sessionRoot, target).split(/[\\/]/)[0];
    if (/^review-[a-zA-Z0-9_-]{6}$/.test(seg)) {
      const info = projectCopyInfo(seg);
      return { kind: 'copy', copyId: seg, folder: info.folder, name: info.name };
    }
    throw Error('请选择具体的工程副本目录（如 data\\sessions\\review-xxxxxx）或独立原工程。');
  }
  if (isInside(target, sessionRoot)) {
    throw Error('请选择具体的一个 OpenFilm 工程文件夹，不能选择工作台外层父目录。');
  }
  if (!hasProjectMarker(target)) {
    throw Error('该文件夹不是已保存的 OpenFilm 工程（未找到 film.html、.openfilm/id 或素材外链清单）。');
  }
  return { kind: 'source', folder: target, name: basename(target) };
}

export const resolveProjectFolder = (rawInput) => resolveProjectTarget(rawInput).folder;

// Folder selection stays on the local process. Neither HTTP nor MCP accepts a path.
export async function startCityCut(port=0, {selectFolder=chooseFolder, worker, project, copyId, autoApply=!worker, autoConnect=!worker, openFolder, onQuit, projectsRoot} = {}) {
  if (project && copyId) throw Error('请选择原工程或已有副本。');
  let source = project, selectedCopy = null, current, picker, preparing, closed = false;
  let selection = randomUUID();
  let quitScheduled = false;
  let copyProgress = null;
  let cleanupResult = null;
  const projectsDir = projectsRoot !== undefined ? projectsRoot : await defaultProjectsDir();

  function applyTarget(target) {
    if (target.kind === 'copy') {
      selectedCopy = target;
      source = undefined;
    } else {
      source = target.folder;
      selectedCopy = null;
    }
    selection = randomUUID();
  }

  const ownerFileOf = (copy) => join(copy.paths.data, 'assistant-owner.json');
  function hasLiveAssistantOwner(copy) {
    try {
      const raw = JSON.parse(readFileSync(ownerFileOf(copy), 'utf8'));
      return Number.isInteger(raw?.pid) && raw.pid !== process.pid && pidAlive(raw.pid);
    } catch {
      return false;
    }
  }

  async function release() {
    if (!current) return;
    const {assistant, copy, owner} = current;
    await assistant?.close();
    rmSync(ownerFileOf(copy), { force: true });
    const state = await inspectStudio(copy.paths);
    if (state.running) {
      if (owner && (state.run.pid !== owner.pid || state.run.key !== owner.key || state.run.origin !== owner.origin))
        throw Error('副本工作台已重启，请在本机核对。');
      const result = await stopStudio(copy.paths);
      if (!result.stopped && result.reason !== 'not-running') throw Error('副本工作台正在使用，请稍后再结束。');
    }
    current = undefined;
    selection = randomUUID();
  }

  let closingPicker;
  const closePicker = () => {
    if (!picker) return Promise.resolve();
    closingPicker ??= picker.close();
    return closingPicker;
  };
  function requestQuit() {
    if (quitScheduled) return;
    quitScheduled = true;
    // Let the HTTP response for quitWorkbench reach the page before the
    // listener and tunnel close. Library callers (tests) stay alive.
    setTimeout(() => {
      void closePicker().then(() => onQuit?.(), () => onQuit?.());
    }, 80);
  }

  async function prepare(previews, resume, existingId=resume?.id, {allowAutoConnect=true}={}) {
    copyProgress = existingId ? null : { done: 0, total: 0, current: '' };
    try {
      const copy = existingId
        ? projectCopyInfo(existingId)
        : await prepareProjectCopyAsync(source, {
          onProgress: (event) => {
            if (!event) return;
            copyProgress = { ...event };
          },
        });
      if (existingId && hasLiveAssistantOwner(copy)) {
        throw Error('此副本已经打开，请回到原连接助手。');
      }
      if (existingId) rmSync(ownerFileOf(copy), { force: true });
      current = {copy};
      try {
        writeFileSync(ownerFileOf(copy), JSON.stringify({ pid: process.pid, startedAt: processStartedAt(process.pid) ?? Date.now(), ownerNonce: randomUUID() }), { flag: 'wx' });
        // If a previous cmd.exe window was closed with `X`, its detached Studio may still be alive;
        // `launcher.mjs start --no-open` is idempotent and adopts/verifies our exact copy Studio.
        await run(runtimes().node ?? process.execPath, [join(WORKBENCH_ROOT,'src/launcher.mjs'),'start','--no-open'],
          {env:{...process.env,OPENFILM_WORKBENCH_DATA:copy.paths.data},windowsHide:true,timeout:60000});
        const state = await inspectStudio(copy.paths);
        if (!state.running) throw Error('副本工作台启动失败。');
        current.owner = state.run;
        const control = await projectController(basename(copy.paths.data), worker, true, {
          pickerUrl:picker.url,
          projectLibrary:projectsDir || undefined,
          previews,
          autoApply: resume
            ? (typeof resume.autoApply === 'boolean' ? resume.autoApply : true)
            : Boolean(autoApply),
          onOwnerChange: (nextOwner) => { if (current) current.owner = nextOwner; },
          onQuit: requestQuit,
          ...(openFolder ? { openFolder } : {}),
        });
        current.control = control;
        current.assistant = await serve(control, 0, true);
        const reconnect = allowAutoConnect && autoConnect && canResumeWorkbenchGrant();
        if ((resume || reconnect) && control.tunnelReady()) {
          if (resume && lastProject()?.binding!==resume.binding) throw Error('副本授权已变化，请重新选择工程。');
          await control.command({action:'connect',run:control.snapshot().run,
            value:{continuous:true,previews,
              autoApply:control.snapshot().info.autoApply}});
        }
      } catch (error) {
        await release();
        throw error;
      }
    } finally {
      copyProgress = null;
    }
  }

  async function command({action,run:expected,value}) {
    if (action === 'quitWorkbench') {
      requestQuit();
      return;
    }
    if (closed || preparing || expected !== selection) throw Error('操作进行中或页面已过期，请刷新。');
    if (action === 'cleanupCopies') {
      cleanupResult = null;
      preparing = (async () => {
        const report = await cleanupProjectCopies({
          currentId: current?.copy ? basename(current.copy.paths.data) : null,
          keepIds: selectedCopy ? [selectedCopy.copyId] : [],
        });
        cleanupResult = {
          scanned: report.scanned,
          deletedCount: report.deletedIds.length,
          freedBytes: report.freedBytes,
          keptCount: report.kept.length,
          errorCount: report.errors.length,
        };
      })();
      try { await preparing; }
      catch (error) {
        if (/^[\u4e00-\u9fff]/.test(error?.message ?? '')) throw error;
        throw Error('清理历史副本失败，请检查磁盘权限。');
      } finally { preparing = undefined; }
      return;
    }
    if (action === 'finish' && current) {
      if (current.control?.snapshot().active) throw Error('请在连接助手中先断开连接或结束待审。');
      preparing = release();
    } else if (action === 'switch' && current) {
      preparing = (async () => {
        const control = current.control;
        if (control?.snapshot().active) {
          await control.command({action:'stop',run:control.snapshot().run});
        }
        await release();
        source = undefined;
        selectedCopy = null;
      })();
    } else if (current) {
      throw Error('请先结束当前副本工作台。');
    } else if (action === 'resume') {
      const last=lastProject();
      if (!last || value!==last.id) throw Error('上次授权已变化，请刷新本机选择页。');
      preparing=prepare(last.previews,last);
    } else if (action === 'choose') {
      preparing = selectFolder(selectedCopy?.folder || source || '').then(folder => {
        if (folder) applyTarget(resolveProjectTarget(folder));
      });
    } else if (action === 'setPath') {
      preparing = Promise.resolve().then(() => {
        applyTarget(resolveProjectTarget(value));
      });
    } else if (action === 'prepare' && (typeof value === 'boolean' || (value && typeof value === 'object' && typeof value.previews === 'boolean'))) {
      const previews = typeof value === 'boolean' ? value : value.previews;
      const typedPath = value && typeof value === 'object' && typeof value.path === 'string' ? value.path.trim() : '';
      if (typedPath) {
        applyTarget(resolveProjectTarget(typedPath));
      }
      if (selectedCopy) {
        const last = lastProject();
        const matchedLast = autoConnect && last && last.id === selectedCopy.copyId ? last : undefined;
        preparing = prepare(matchedLast ? matchedLast.previews : previews, matchedLast, selectedCopy.copyId);
      } else if (source) {
        preparing = prepare(previews);
      } else {
        throw Error('请先选择或输入 OpenFilm 工程路径。');
      }
    } else {
      throw Error('请先选择 OpenFilm 工程。');
    }
    try { await preparing; }
    catch (error) {
      if (error.code === 'ENOSPC') throw Error('磁盘空间不足，无法建立工程副本。');
      if (/^[\u4e00-\u9fff]/.test(error.message)) throw error;
      throw Error('无法准备工程。请核对工程文件、OpenFilm 版本与磁盘空间。');
    } finally { preparing = undefined; }
  }

  picker = await serve({
    snapshot: () => {
      const last=!current && lastProject();
      const displayName = selectedCopy ? `${selectedCopy.name}（已有副本）` : (source && basename(source));
      const displayPath = selectedCopy ? selectedCopy.folder : (source || '');
      return {run:selection, name:displayName, path:displayPath, url:current?.assistant?.url,
        projects: scanProjects(projectsDir),
        last:last && {id:last.id,name:last.name,previews:last.previews,
          ...(typeof last.autoApply === 'boolean' ? {autoApply:last.autoApply} : {})},
        folder:current?.copy.folder,busy:!!preparing, active:!!current?.control?.snapshot().active,
        progress:copyProgress?{...copyProgress}:null, cleanup:cleanupResult?{...cleanupResult}:null};
    },
    command,
    async close() {
      closed = true;
      await preparing?.catch(() => {});
      await release();
    },
  }, port, 'picker');
  // Only an explicit local startup argument can skip the native picker.
  // The assistant still starts offline, without thumbnail consent.
  if (project || copyId) {
    try {
      preparing = prepare(false, undefined, copyId, {allowAutoConnect:false});
      try { await preparing; } finally { preparing = undefined; }
    }
    catch (error) { await picker.close(); throw error; }
  }
  return {...picker, close: closePicker, assistantUrl:current?.assistant?.url};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({options:{project:{type:'string'},copy:{type:'string'},'no-open':{type:'boolean'},background:{type:'boolean'}}});
  if (values.background && !process.env.OPENFILM_CITY_BACKGROUND) {
    // Detach from the console window so the .cmd launcher can close immediately.
    const args = process.argv.slice(2).filter((arg) => arg !== '--background');
    try {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
        detached: true, stdio: 'ignore', windowsHide: true, cwd: WORKBENCH_ROOT,
        env: { ...process.env, OPENFILM_CITY_BACKGROUND: '1' },
      });
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      child.unref();
      process.exit(0);
    } catch (error) {
      console.error('无法在后台启动工作台：' + (error?.message ?? error));
      process.exit(1);
    }
  }
  const picker = await startCityCut(0, {project:values.project,copyId:values.copy,onQuit:() => process.exit(0)});
  console.log('OpenFilmCut 本机工程选择页 ' + picker.url);
  if (picker.assistantUrl) console.log('OpenFilmCut 本机工程助手 ' + picker.assistantUrl);
  console.log('请保留此窗口。按 Ctrl+C 结束本次连接及副本工作台。');
  const closePicker = () => picker.close();
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
    closePicker().catch(() => { console.error('副本工作台未能正常退出，请核对本机任务。'); process.exitCode = 1; });
  });
  if (!values['no-open']) await openBrowser(picker.assistantUrl ?? picker.url);
}
