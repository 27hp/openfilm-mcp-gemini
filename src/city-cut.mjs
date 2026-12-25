import { WorkbenchError } from './i18n/errors.mjs';
import { t } from './i18n/index.mjs';
import { currentLocale } from './i18n/node.mjs';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { isInside, OPENFILM_DIR, WORKBENCH_ROOT } from './config.mjs';
import { MEDIA_LINKS } from './media-links.mjs';
import { projectCopyInfo, sessionRoot } from './project-copy.mjs';
import { lastProject, canResumeWorkbenchGrant } from './project-grant.mjs';
import { serve } from './gemini-assistant.mjs';
import { projectController } from './project-assistant.mjs';
import { openBrowser } from './browser.mjs';

const run = promisify(execFile);
const isCopyId = (value) => typeof value === 'string' && /^review-[a-zA-Z0-9_-]{6}$/.test(value);

async function defaultProjectsDir() {
  try {
    const loc = await import(pathToFileURL(join(OPENFILM_DIR, 'src/locations.mjs')).href);
    const dir = loc.libraryRoot?.();
    return typeof dir === 'string' && existsSync(dir) ? dir : '';
  } catch {
    return '';
  }
}

const hasProjectMarker = (folder) => ['film.html', '.openfilm/id', MEDIA_LINKS].some((rel) => existsSync(join(folder, rel)));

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
  const locale = currentLocale();
  const startAt = (typeof initialDir === 'string' && initialDir && existsSync(initialDir))
    ? initialDir
    : await defaultProjectsDir();
  if (process.platform === 'darwin') {
    const appleScript = [
      'set startAt to system attribute "OPENFILM_PICK_AT"',
      'set folderPrompt to system attribute "OPENFILM_PICK_PROMPT"',
      'try',
      '  if startAt is not "" then',
      '    set picked to choose folder with prompt folderPrompt default location (POSIX file startAt)',
      '  else',
      '    set picked to choose folder with prompt folderPrompt',
      '  end if',
      '  return POSIX path of picked',
      'on error number -128',
      '  return ""',
      'end try',
    ].join('\n');
    try {
      const { stdout } = await run('/usr/bin/osascript', ['-e', appleScript], {
        encoding: 'utf8',
        env: { ...process.env, OPENFILM_PICK_AT: startAt, OPENFILM_PICK_PROMPT: t('folder.prompt', {}, locale) },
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
    '$dialog.Title = $env:OPENFILM_PICK_PROMPT',
    '$dialog.ValidateNames = $false',
    '$dialog.CheckFileExists = $false',
    '$dialog.CheckPathExists = $true',
    '$dialog.Filter = $env:OPENFILM_PICK_FILTER + "|*.*"',
    '$dialog.FileName = $env:OPENFILM_PICK_SELECT',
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
  const { stdout } = await run(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-STA', '-Command', script], {
      windowsHide: false,
      encoding: 'utf8',
      env: {
        ...process.env,
        OPENFILM_PICK_AT: startAt,
        OPENFILM_PICK_PROMPT: t('folder.windowsTitle', {}, locale),
        OPENFILM_PICK_FILTER: t('folder.filter', {}, locale),
        OPENFILM_PICK_SELECT: t('folder.select', {}, locale),
      },
    });
  return stdout.trim();
}

export function resolveProjectTarget(rawInput) {
  if (typeof rawInput !== 'string') throw new WorkbenchError('PROJECT_PATH_REQUIRED');
  let cleaned = rawInput.trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(cleaned)) {
    try { cleaned = fileURLToPath(cleaned); }
    catch { throw new WorkbenchError('PROJECT_FILE_URL_INVALID'); }
  }
  if (!cleaned || !isAbsolute(cleaned)) {
    throw new WorkbenchError('PROJECT_PATH_ABSOLUTE');
  }
  let target = resolve(cleaned);
  const st = statSync(target, { throwIfNoEntry: false });
  if (!st) throw new WorkbenchError('PROJECT_PATH_NOT_FOUND');
  if (st.isFile()) {
    if (['id', basename(MEDIA_LINKS)].includes(basename(target).toLowerCase()) && basename(dirname(target)).toLowerCase() === '.openfilm') {
      target = dirname(dirname(target));
    } else {
      target = dirname(target);
    }
  } else if (!st.isDirectory()) {
    throw new WorkbenchError('PROJECT_FOLDER_INVALID');
  }
  // If the user pasted a legacy workbench copy path (e.g. data/sessions/review-xxxxxx/...),
  // locate its inner project folder containing film.html directly in place.
  if (isInside(sessionRoot, target) && resolve(target) !== resolve(sessionRoot)) {
    if (hasProjectMarker(target)) {
      return { kind: 'source', folder: target, name: basename(target) };
    }
    const seg = relative(sessionRoot, target).split(/[\\/]/)[0];
    if (isCopyId(seg)) {
      try {
        const info = projectCopyInfo(seg);
        if (hasProjectMarker(info.folder)) {
          return { kind: 'source', folder: info.folder, name: info.name };
        }
      } catch { /* fall through */ }
    }
    throw new WorkbenchError('PROJECT_FOLDER_SPECIFIC');
  }
  if (isInside(target, sessionRoot)) {
    throw new WorkbenchError('PROJECT_PARENT_FORBIDDEN');
  }
  if (!hasProjectMarker(target)) {
    throw new WorkbenchError('PROJECT_MARKERS_MISSING');
  }
  return { kind: 'source', folder: target, name: basename(target) };
}

export const resolveProjectFolder = (rawInput) => resolveProjectTarget(rawInput).folder;

// Folder selection stays on the local process. Neither HTTP nor MCP accepts a path.
export async function startCityCut(port = 0, {
  selectFolder = chooseFolder,
  worker,
  project,
  copyId,
  autoApply = !worker,
  autoConnect = !worker,
  autoStartTunnel = !worker,
  openFolder,
  onQuit,
  projectsRoot,
} = {}) {
  if (project && copyId) throw new WorkbenchError('PROJECT_PICK_ONE');
  let source = project ? resolve(project) : undefined;
  let current;
  let picker;
  let preparing;
  let closed = false;
  let selection = randomUUID();
  let quitScheduled = false;
  const projectsDir = projectsRoot !== undefined ? projectsRoot : await defaultProjectsDir();

  function applyTarget(target) {
    source = target.folder;
    selection = randomUUID();
  }

  async function release() {
    if (!current) return;
    const { assistant } = current;
    await assistant?.close();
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

  async function prepare(previews, resume, existingTarget = resume?.folder || resume?.id, { allowAutoConnect = true } = {}) {
    const folder = existingTarget
      ? (isCopyId(existingTarget) && !existsSync(existingTarget) ? projectCopyInfo(existingTarget).folder : resolve(existingTarget))
      : resolve(source);
    current = { folder };
    try {
      const control = await projectController(folder, worker, true, {
        pickerUrl: picker.url,
        projectLibrary: projectsDir || undefined,
        previews,
        autoApply: resume
          ? (typeof resume.autoApply === 'boolean' ? resume.autoApply : true)
          : Boolean(autoApply),
        onQuit: requestQuit,
        ...(openFolder ? { openFolder } : {}),
      });
      current.control = control;
      current.assistant = await serve(control, 0, true);
      const reconnect = allowAutoConnect && autoConnect && (canResumeWorkbenchGrant() || autoStartTunnel);
      if ((resume || reconnect) && control.tunnelReady()) {
        if (resume && lastProject()?.binding !== resume.binding) throw new WorkbenchError('PROJECT_GRANT_CHANGED');
        await control.command({
          action: 'connect',
          run: control.snapshot().run,
          value: {
            continuous: true,
            previews,
            autoApply: control.snapshot().info.autoApply,
          },
        });
      }
    } catch (error) {
      await release();
      throw error;
    }
  }

  async function command({ action, run: expected, value }) {
    if (action === 'quitWorkbench') {
      requestQuit();
      return;
    }
    if (closed || preparing || expected !== selection) throw new WorkbenchError('PICKER_BUSY_OR_STALE');
    if (action === 'finish' && current) {
      if (current.control?.snapshot().active) throw new WorkbenchError('PROJECT_DISCONNECT_FIRST');
      preparing = release();
    } else if (action === 'switch' && current) {
      preparing = (async () => {
        const control = current.control;
        if (control?.snapshot().active) {
          await control.command({ action: 'stop', run: control.snapshot().run });
        }
        await release();
        source = undefined;
      })();
    } else if (current) {
      throw new WorkbenchError('PROJECT_CLOSE_FIRST');
    } else if (action === 'resume') {
      const last = lastProject();
      if (!last || (value !== last.id && value !== last.folder)) throw new WorkbenchError('PROJECT_LAST_GRANT_CHANGED');
      preparing = prepare(last.previews, last, last.folder || last.id);
    } else if (action === 'choose') {
      preparing = selectFolder(source || '').then((folder) => {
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
      if (source) {
        const last = lastProject();
        const matchedLast = autoConnect && last && (last.folder === source || last.id === source) ? last : undefined;
        preparing = prepare(matchedLast ? matchedLast.previews : previews, matchedLast, source);
      } else {
        throw new WorkbenchError('PROJECT_PICK_OR_PASTE');
      }
    } else {
      throw new WorkbenchError('PROJECT_SELECT_FIRST');
    }
    try { await preparing; }
    catch (error) {
      if (error.code === 'ENOSPC') throw new WorkbenchError('PROJECT_DISK_FULL');
      if (error instanceof WorkbenchError || /^\p{Script=Han}/u.test(error.message)) throw error;
      throw new WorkbenchError('PROJECT_PREPARE_FAILED');
    } finally { preparing = undefined; }
  }

  picker = await serve({
    snapshot: () => {
      const last = !current && lastProject();
      return {
        run: selection,
        name: source && basename(source),
        path: source || '',
        url: current?.assistant?.url,
        projects: scanProjects(projectsDir),
        last: last && {
          id: last.id || last.folder,
          folder: last.folder,
          name: last.name,
          previews: last.previews,
          ...(typeof last.autoApply === 'boolean' ? { autoApply: last.autoApply } : {}),
        },
        folder: current?.folder,
        busy: !!preparing,
        active: !!current?.control?.snapshot().active,
        progress: null,
        cleanup: null,
      };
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
      preparing = prepare(false, undefined, copyId || project, { allowAutoConnect: false });
      try { await preparing; } finally { preparing = undefined; }
    } catch (error) {
      await picker.close();
      throw error;
    }
  }
  return { ...picker, close: closePicker, assistantUrl: current?.assistant?.url };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { project: { type: 'string' }, copy: { type: 'string' }, 'no-open': { type: 'boolean' }, background: { type: 'boolean' } } });
  if (values.background && !process.env.OPENFILM_CITY_BACKGROUND) {
    // Detach from the console window so the .cmd launcher can close immediately.
    const args = process.argv.slice(2).filter((arg) => arg !== '--background');
    try {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
        detached: true, stdio: 'ignore', windowsHide: true, cwd: WORKBENCH_ROOT,
        env: { ...process.env, OPENFILM_CITY_BACKGROUND: '1' },
      });
      await new Promise((resolveSpawn, rejectSpawn) => {
        child.once('spawn', resolveSpawn);
        child.once('error', rejectSpawn);
      });
      child.unref();
      process.exit(0);
    } catch (error) {
      console.error('无法在后台启动工作台：' + (error?.message ?? error));
      process.exit(1);
    }
  }
  const picker = await startCityCut(0, { project: values.project, copyId: values.copy, onQuit: () => process.exit(0) });
  console.log('OpenFilmCut 本机工程选择页 ' + picker.url);
  if (picker.assistantUrl) console.log('OpenFilmCut 本机工程助手 ' + picker.assistantUrl);
  console.log('请保留此窗口。按 Ctrl+C 结束本次连接。');
  const closePicker = () => picker.close();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    closePicker().catch(() => { console.error('工程工作台未能正常退出，请核对本机任务。'); process.exitCode = 1; });
  });
  if (!values['no-open']) await openBrowser(picker.assistantUrl ?? picker.url);
}
