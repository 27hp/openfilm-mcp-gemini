#!/usr/bin/env node
// @ts-check
/**
 * OpenFilm AI Workbench launcher.
 *
 *   start [--no-open] [--project <folder>]   start the isolated Studio if needed, open the editor in the browser
 *   stop                                     stop the workbench's Studio (never anything else)
 *   status [--json]                          is it running, where, which data folder
 *   open [folder]                            open the editor (or a project folder) again
 *   list [--json]                            the workbench's projects
 *   doctor                                   check OpenFilm, runtimes, plugin, data folder, port
 *   desktop [name|number]                    hand a project folder to the daily OpenFilm desktop app (the user's own
 *                                            "open project" action, sent to the authenticated Studio)
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { handoff } from './desktop-handoff.mjs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  DEFAULT_PORT, SUPPORTED_OPENFILM_VERSIONS, OPENFILM_DIR, PLUGIN_SOURCE, WORKBENCH_ROOT,
  assertInsideWorkbench, buildEnv, dataPaths, readOpenfilmVersion, runtimes,
} from './config.mjs';
import { choosePort } from './ports.mjs';
import { ensurePluginAllowed, pluginState, syncPlugin } from './plugin.mjs';
import { inspectStudio, openInStudio, pidAlive, startStudio, stopStudio } from './studio.mjs';
import { openBrowser } from './browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A small start lock so two quick double-clicks cannot start two Studios in one data folder. */
function acquireStartLock(paths) {
  const file = join(paths.data, 'launcher.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      closeSync(fd);
      return () => { try { rmSync(file, { force: true }); } catch { /* gone */ } };
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') throw e;
      let info = null;
      try { info = JSON.parse(readFileSync(file, 'utf8')); } catch { /* broken */ }
      if (info?.pid && pidAlive(info.pid) && Date.now() - Number(info.at ?? 0) < 30_000) return null;
      try { rmSync(file, { force: true }); } catch { /* gone */ }
    }
  }
  return null;
}

function ensureDirs(paths) {
  for (const dir of [paths.data, paths.home, paths.library, paths.skills, paths.saved, paths.exports, paths.trash, paths.logs]) {
    mkdirSync(assertInsideWorkbench(paths, dir), { recursive: true });
  }
}

/** Projects in the workbench's own library: folders with `.openfilm/id` or `film.html`. */
export function listProjects(paths) {
  /** @type {{ name: string, path: string, id: string, hasFilm: boolean }[]} */
  const out = [];
  let entries = [];
  try { entries = readdirSync(paths.library, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const folder = join(paths.library, ent.name);
    let id = '';
    try { id = readFileSync(join(folder, '.openfilm', 'id'), 'utf8').trim(); } catch { /* not a project yet */ }
    const hasFilm = existsSync(join(folder, 'film.html'));
    if (!id && !hasFilm) continue;
    out.push({ name: ent.name, path: folder, id, hasFilm });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Copy/refresh the workbench plugin and make sure the workbench prefs allow it. */
function preparePlugin(paths) {
  const synced = syncPlugin(paths);
  const allowed = ensurePluginAllowed(paths);
  return { ...synced, allowed: allowed.changed };
}

async function startWorkbench({ noOpen = false, project = null } = {}) {
  const paths = dataPaths();
  const target = project ? assertInsideWorkbench({ data: paths.library }, project, '工程目录') : null;
  if (target && (!statSync(target, { throwIfNoEntry: false })?.isDirectory() || target.toLowerCase() === paths.library.toLowerCase())) throw new Error('请选择工作台 Projects 内已存在的工程目录。');
  ensureDirs(paths);
  for (const entry of [join(paths.data, 'launcher.lock'), join(paths.home, 'run.json')]) assertInsideWorkbench(paths, entry);
  const logFile = assertInsideWorkbench(paths, join(paths.logs, 'studio.log'));
  let st = await inspectStudio(paths);
  let started = false;
  let plugin = null;

  if (!st.running && st.alive.length && !st.conflict) {
    /* a supervisor is alive (starting, or restarting its worker): give it a few seconds before doing anything */
    for (let i = 0; i < 48 && !st.running; i++) { await sleep(250); st = await inspectStudio(paths); }
    if (!st.running && st.alive.length && !st.conflict) {
      throw new Error(`工作台的后台进程（PID ${st.alive.join(', ')}）还在，但 Studio 没有响应。请先运行「停止工作台」，再重新启动。\n日志：${logFile}`);
    }
  }

  if (!st.running && st.conflict) {
    if (st.alive.length === 0) {
      /* a leftover run.json from a Studio that is gone, its port now used by someone else: drop the stale file */
      rmSync(join(paths.home, 'run.json'), { force: true });
      st = { running: false, run: null, said: null, conflict: false, alive: [], stale: false };
    } else {
      throw new Error(`run.json 指向的端口 ${st.run?.origin} 上运行的是另一个 OpenFilm Studio（不属于本工作台），且后台进程仍在。未做任何改动；请检查是否改过数据目录，或运行 doctor。`);
    }
  }

  if (!st.running) {
    const release = acquireStartLock(paths);
    if (!release) {
      /* another launcher is starting right now: wait for its Studio instead of starting a second one */
      for (let i = 0; i < 60 && !st.running; i++) { await sleep(250); st = await inspectStudio(paths); }
      if (!st.running) throw new Error('另一个启动器正在启动工作台，请稍等片刻再试。');
    } else {
      try {
        plugin = preparePlugin(paths);
        const port = await choosePort({ preferred: DEFAULT_PORT, override: process.env.OPENFILM_WORKBENCH_PORT });
        const env = buildEnv({ data: paths, port });
        await startStudio({ paths, env, openfilmDir: OPENFILM_DIR, logFile });
        started = true;
        st = await inspectStudio(paths);
        if (!st.running) throw new Error(`Studio 启动后未能通过健康检查。日志：${logFile}`);
      } finally {
        release();
      }
    }
  }

  const run = st.run;
  if (!run) throw new Error(`找不到 Studio 的运行信息：${join(paths.home, 'run.json')}`);
  /* now:false: Studio's own browser opener (rundll32) did nothing on Windows 11; the launcher opens it itself.
     Studio still tells any already-open workbench page to switch, and says how many visible pages it has. */
  const opened = await openInStudio(run, { path: target, now: false });
  const browser = !noOpen && !opened.pages ? await openBrowser(opened.url) : null;
  return { paths, started, run, plugin, opened, browser, logFile };
}

async function cmdStart(args) {
  const noOpen = args.includes('--no-open');
  let project = null;
  const pi = args.indexOf('--project');
  if (pi >= 0 && args[pi + 1]) project = args[pi + 1];
  const r = await startWorkbench({ noOpen, project });
  const version = readOpenfilmVersion();
  console.log(r.started ? `OpenFilm AI 工作台已启动：${r.run.origin}` : `OpenFilm AI 工作台已在运行：${r.run.origin}`);
  console.log(`  OpenFilm：${version ?? '未知版本'}（${OPENFILM_DIR}）`);
  console.log(`  数据目录：${r.paths.data}`);
  console.log(`  日志文件：${r.logFile}`);
  if (r.opened?.project?.name) console.log(`  当前工程：${r.opened.project.name}`);
  if (noOpen) {
    console.log(`  浏览器地址：${r.opened.url}`);
  } else if (r.opened?.pages > 0) {
    console.log('  已在打开的工作台页面中切换（没有重复打开浏览器窗口）。');
  } else if (r.browser?.ok) {
    console.log(`  已在默认浏览器打开工作台（${r.browser.command}）。`);
  } else {
    console.log(`  未能自动打开浏览器。请手动在浏览器打开下面的地址：\n  ${r.opened.url}`);
    return 1;
  }
  if (r.plugin?.changed) console.log('  已同步工作台专用插件到独立 Skills 目录。');
  return 0;
}

async function cmdStop() {
  const paths = dataPaths();
  const r = await stopStudio(paths);
  if (r.stopped) {
    console.log('工作台已关闭。');
    return 0;
  }
  if (r.reason === 'not-running') { console.log('工作台没有在运行。'); return 0; }
  if (r.reason === 'conflict') { console.log('run.json 指向的 Studio 不属于本工作台，未做任何操作。'); return 0; }
  if (r.reason === 'busy') { console.log('工作台有任务进行中，请等任务完成后再停止。'); return 1; }
  if (r.reason === 'starting') { console.log('工作台正在启动中，请稍后再试。'); return 1; }
  console.log(`工作台未能关闭，请查看日志：${join(paths.logs, 'studio.log')}`);
  return 1;
}

async function cmdStatus(args) {
  const paths = dataPaths();
  const st = await inspectStudio(paths);
  const plugin = pluginState(paths);
  const projects = listProjects(paths);
  const info = {
    data: paths.data,
    running: st.running,
    origin: st.running ? st.run.origin : null,
    port: st.running ? Number(new URL(st.run.origin).port) : null,
    version: st.said?.version ?? null,
    pid: st.run?.pid ?? null,
    supervisor: st.run?.supervisor ?? null,
    projects: projects.length,
    plugin,
    log: join(paths.logs, 'studio.log'),
    openfilm: { dir: OPENFILM_DIR, version: readOpenfilmVersion() },
    conflict: st.conflict,
  };
  if (args.includes('--json')) { console.log(JSON.stringify(info, null, 2)); return 0; }
  console.log(st.running ? `运行中：${info.origin}（OpenFilm ${info.version}，PID ${info.pid}）` : '未运行');
  console.log(`  数据目录：${info.data}`);
  console.log(`  工程数量：${info.projects}`);
  console.log(`  工作台插件：${plugin.installed ? '已安装' : '未安装'}，${plugin.allowed ? '已授权' : '未授权'}（${plugin.target}）`);
  console.log(`  日志文件：${info.log}`);
  if (st.conflict) console.log(`  注意：端口上的 Studio 不属于本工作台（${st.run?.origin}）。`);
  if (st.run && !st.running && st.alive.length) console.log(`  注意：后台进程仍在（PID ${st.alive.join(', ')}），但 Studio 没有响应。`);
  return 0;
}

function cmdList(args) {
  const paths = dataPaths();
  const projects = listProjects(paths);
  if (args.includes('--json')) { console.log(JSON.stringify(projects, null, 2)); return 0; }
  if (!projects.length) { console.log(`工作台工程库里还没有工程：${paths.library}`); return 0; }
  projects.forEach((p, i) => console.log(`${i + 1}. ${p.name}${p.hasFilm ? '' : '（尚未剪辑）'}  id=${p.id || '?'}  ${p.path}`));
  return 0;
}

async function cmdDoctor() {
  const paths = dataPaths();
  const version = readOpenfilmVersion();
  const rt = runtimes();
  const checks = [];
  const add = (ok, name, detail = '') => checks.push({ ok, name, detail });

  add(Boolean(version), 'OpenFilm 安装', version ? `${version}  ${OPENFILM_DIR}` : `找不到 ${join(OPENFILM_DIR, 'package.json')}（可用 OPENFILM_DIR 指定）`);
  if (version && !SUPPORTED_OPENFILM_VERSIONS.includes(version)) add(true, 'OpenFilm 版本提示', `本工作台按 ${SUPPORTED_OPENFILM_VERSIONS.join(' / ')} 开发和验证，当前为 ${version}`);
  add(Boolean(rt.node), '随附 Node 运行时', rt.node ?? '未找到（将使用当前 Node 进程）');
  add(Boolean(rt.ffmpegDir), '随附 ffmpeg / ffprobe', rt.ffmpegDir ?? '未找到（导出、缩略图、时长探测会失败）');
  add(Boolean(rt.playwrightDir), '随附无头浏览器', rt.playwrightDir ?? '未找到（页面渲染和导出会尝试下载）');
  add(existsSync(join(PLUGIN_SOURCE, 'plugin.json')) && existsSync(join(PLUGIN_SOURCE, 'ui.js')) && existsSync(join(PLUGIN_SOURCE, 'core', 'bridge.mjs')), '工作台插件源码', PLUGIN_SOURCE);
  try {
    mkdirSync(assertInsideWorkbench(paths, paths.data), { recursive: true });
    const probe = join(paths.data, `.doctor-${process.pid}.tmp`);
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
    add(true, '数据目录可写', paths.data);
  } catch (e) {
    add(false, '数据目录可写', `${paths.data}: ${e instanceof Error ? e.message : e}`);
  }
  const st = await inspectStudio(paths);
  if (st.running) add(true, '端口', `Studio 正在 ${st.run.origin} 运行（占用 ${new URL(st.run.origin).port}–${Number(new URL(st.run.origin).port) + 2}）`);
  else {
    const port = await choosePort({ preferred: DEFAULT_PORT, override: process.env.OPENFILM_WORKBENCH_PORT });
    add(port !== 0, '端口', port ? `将使用 ${port}–${port + 2}` : `默认端口 ${DEFAULT_PORT} 与备用范围都被占用，将由 Studio 自动选择`);
  }
  add(!st.conflict, '数据目录隔离', st.conflict ? `端口 ${st.run?.origin} 上的 Studio 不属于本工作台` : `全部写入 ${paths.data}`);
  console.log('OpenFilm AI 工作台 · 环境检查');
  for (const c of checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? `：${c.detail}` : ''}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(failed ? `\n${failed} 项未通过。` : '\n全部通过。');
  return failed ? 1 : 0;
}

async function cmdDesktop(args) {
  const paths = dataPaths();
  const projects = listProjects(paths);
  if (!projects.length) { console.log(`工作台工程库里还没有工程：${paths.library}`); return 1; }
  let chosen = null;
  const want = args.find((a) => !a.startsWith('-'));
  if (want) {
    const n = Number(want);
    chosen = Number.isInteger(n) && n >= 1 && n <= projects.length ? projects[n - 1]
      : projects.find((p) => p.name === want || p.id === want) ?? null;
    if (!chosen) { console.log(`找不到工程「${want}」。可用工程：`); projects.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}`)); return 1; }
  } else {
    console.log('请先停止在工作台编辑这个工程。选好后会自动打开 OpenFilm 桌面版。\n');
    projects.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}${p.hasFilm ? '' : '（尚未剪辑）'}  ${p.path}`));
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let ans = '';
    try { ans = (await rl.question('\n请输入工程编号（直接回车取消）：')).trim(); } finally { rl.close(); }
    if (!ans) { console.log('已取消。'); return 0; }
    const n = Number(ans);
    chosen = Number.isInteger(n) && n >= 1 && n <= projects.length ? projects[n - 1] : null;
    if (!chosen) { console.log('编号无效，已取消。'); return 1; }
  }
  const result = await handoff({ paths, project: chosen });
  console.log(`已交给桌面版「${result.name}」。请切到 OpenFilm 核对时间线，避免同时在两边编辑。`);
  return 0;
}

function usage() {
  console.log(`OpenFilm AI 工作台启动器

  node src/launcher.mjs start [--no-open] [--project <folder>]   启动工作台并打开浏览器（默认命令）
  node src/launcher.mjs stop                                     关闭工作台
  node src/launcher.mjs status [--json]                          查看运行状态
  node src/launcher.mjs open [folder]                            重新打开工作台（或某个工程目录）
  node src/launcher.mjs list [--json]                            列出工作台工程
  node src/launcher.mjs doctor                                   环境检查
  node src/launcher.mjs desktop [编号|工程名]                    交给 OpenFilm 桌面版打开（用户操作）

环境变量：
  OPENFILM_WORKBENCH_DATA   工作台数据目录（默认 <工作台>/data）
  OPENFILM_WORKBENCH_PORT   固定 Studio 起始端口（默认 ${DEFAULT_PORT}）
  OPENFILM_DIR              OpenFilm 的 openfilm 包目录（默认 ${OPENFILM_DIR}）`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'start';
  const rest = argv[0] && !argv[0].startsWith('-') ? argv.slice(1) : argv;
  let code = 0;
  try {
    switch (cmd) {
      case 'start': code = await cmdStart(rest); break;
      case 'open': code = await cmdStart(rest[0] && !rest[0].startsWith('-') ? ['--project', rest[0], ...rest.slice(1)] : rest); break;
      case 'stop': code = await cmdStop(); break;
      case 'status': code = await cmdStatus(rest); break;
      case 'list': code = cmdList(rest); break;
      case 'doctor': code = await cmdDoctor(); break;
      case 'desktop': code = await cmdDesktop(rest); break;
      case 'help': case '--help': case '-h': usage(); break;
      default: console.error(`未知命令：${cmd}\n`); usage(); code = 2;
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    code = 1;
  }
  process.exitCode = code;
}

await main();
