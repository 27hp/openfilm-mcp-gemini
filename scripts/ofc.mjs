#!/usr/bin/env node
/**
 * Small local bridge for Gemini Local Harness.
 *
 * It talks to the OpenFilm desktop MCP over stdio. No ngrok, OAuth, password,
 * or token is read by this process. The project directory must be supplied
 * explicitly with --project or OPENFILM_PROJECT_DIR.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exitCode = code;
}

function option(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function desktopRuntime() {
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const root = join(programFiles, 'OpenFilm', 'resources');
  const node = join(root, 'runtime', 'node', 'node.exe');
  const cli = join(root, 'app.asar.unpacked', 'node_modules', 'openfilm', 'bin', 'openfilm.mjs');
  if (!existsSync(node) || !existsSync(cli)) {
    throw new Error(`找不到 OpenFilm 桌面运行时：${root}`);
  }
  return { node, cli, root };
}

function projectDir() {
  const dir = option('--project') || process.env.OPENFILM_PROJECT_DIR;
  if (!dir) throw new Error('请提供 --project <OpenFilm工程目录>，或设置 OPENFILM_PROJECT_DIR');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`工程目录不存在：${dir}`);
  return dir;
}

async function callOpenFilm(tool, args, folder) {
  const runtime = desktopRuntime();
  const env = {
    ...process.env,
    OPENFILM_NO_UPDATE_CHECK: '1',
    OPENFILM_NO_BROWSER: '1',
    PATH: `${join(runtime.root, 'runtime', 'ffmpeg')};${process.env.PATH || ''}`,
    PLAYWRIGHT_BROWSERS_PATH: join(runtime.root, 'runtime', 'ms-playwright'),
  };
  const child = spawn(runtime.node, [runtime.cli, 'mcp'], {
    cwd: folder,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-2000); });
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const send = (method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
    return id;
  };
  const next = async expectedId => {
    for (;;) {
      const item = await reader.next();
      if (item.done) throw new Error(`OpenFilm MCP 已退出${stderr ? `：${stderr}` : ''}`);
      const message = JSON.parse(item.value);
      if (message.id !== expectedId) continue;
      if (message.error) throw new Error(message.error.message || 'OpenFilm MCP 调用失败');
      if (message.result?.isError) throw new Error(message.result.content?.map(x => x.text).join('\n') || 'OpenFilm MCP 调用失败');
      return message.result;
    }
  };
  const timer = setTimeout(() => child.kill(), 90000);
  try {
    await next(send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'Gemini-Local-OpenFilmBridge', version: '0.1.0' },
    }));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
    const listed = await next(send('tools/list'));
    const names = (listed.tools || []).map(item => item.name);
    if (tool === null) return listed;
    if (!names.includes(tool)) throw new Error(`OpenFilm 当前未暴露工具：${tool}`);
    return await next(send('tools/call', { name: tool, arguments: args }));
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill();
  }
}

const command = process.argv[2];
const tools = {
  tools: [null, {}],
  call: [option('--tool'), (() => {
    const raw = option('--args');
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw new Error('--args 必须是合法 JSON'); }
  })()],
};

if (!tools[command]) {
  fail('用法：node scripts/ofc.mjs <tools|call> --project <工程目录> [--tool <工具名> --args <JSON字符串>]');
} else if (command === 'call' && !option('--tool')) {
  fail('call 需要 --tool <OpenFilm 原生工具名>');
} else {
  try {
    const [tool, args] = tools[command];
    const result = await callOpenFilm(tool, args, projectDir());
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
