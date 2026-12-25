import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { OPENFILM_DIR, SUPPORTED_OPENFILM_VERSIONS, WORKBENCH_ROOT, readOpenfilmVersion, runtimes } from '../src/config.mjs';
import { downloadNgrok, importSystemNgrokToken, ngrokSetupStatus } from '../src/ngrok.mjs';

const { values } = parseArgs({ options: { 'check-only': { type: 'boolean' }, 'no-open': { type: 'boolean' } } });
const windows = process.platform === 'win32';
const npm = windows ? 'npm.cmd' : 'npm';
const spawnQuietly = (command, args, options = {}) => spawnSync(command, args, {
  cwd: WORKBENCH_ROOT, stdio: 'ignore', windowsHide: true, ...options,
});
const npmAvailable = (windows ? spawnQuietly('where.exe', [npm]) : spawnQuietly(npm, ['--version'], { timeout: 3000 })).status === 0;
const version = readOpenfilmVersion();
const runtime = runtimes();
const openfilmReady = SUPPORTED_OPENFILM_VERSIONS.includes(version) && Boolean(runtime.node && runtime.ffmpegDir)
  && existsSync(join(OPENFILM_DIR, 'bin/openfilm.mjs'));
const oidcDir = join(WORKBENCH_ROOT, 'runtime/oidc/node_modules/oidc-provider');
function oidcReady() {
  try {
    return JSON.parse(readFileSync(join(oidcDir, 'package.json'), 'utf8')).version === '9.16.2'
      && existsSync(join(oidcDir, 'lib/index.js'));
  } catch { return false; }
}

async function onboard() {
  if (values['check-only']) {
    console.log(JSON.stringify({
      openfilm: { version, ready: openfilmReady, nodeReady: !!runtime.node, ffmpegReady: !!runtime.ffmpegDir },
      npmAvailable, oidc: { version: '9.16.2', ready: oidcReady() }, ngrok: ngrokSetupStatus(),
    }, null, 2));
    return;
  }
  if (!openfilmReady) throw Error('未找到完整的 OpenFilm 0.5.7 / 0.5.8 本机运行时。');
  if (!oidcReady()) {
    if (!npmAvailable) throw Error('缺少 OAuth 运行时，请安装 npm 或使用带依赖的发布包。');
    const result = windows
      ? spawnQuietly(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', 'npm.cmd ci --prefix runtime/oidc --ignore-scripts --no-audit --no-fund'],
        { timeout: 180_000 },
      )
      : spawnQuietly(
        'npm',
        ['ci', '--prefix', 'runtime/oidc', '--ignore-scripts', '--no-audit', '--no-fund'],
        { timeout: 180_000 },
      );
    if (result.status !== 0 || !oidcReady()) throw Error('OAuth 运行时安装失败。');
  }
  const ngrok = ngrokSetupStatus();
  if (!ngrok.binaryReady && !(await downloadNgrok({ signal: AbortSignal.timeout(120_000) })).ok) {
    console.warn('未能安装并校验官方 ngrok，可在本机工作台重试。');
  }
  if (!ngrok.credentialReady && ngrok.systemConfigDetected && !importSystemNgrokToken().ok) {
    console.warn('未能导入本机 ngrok 配置，可在工作台使用本机安全输入框。');
  }

  console.log('① 在本机选择工程并开启连接。首次绑定免费 ngrok 域名前，先打开工作台提供的公网根地址。');
  console.log('② 在 Gemini 添加 MCP 地址，从等待页打开本机确认页面，点击「确认本次 Gemini 工程授权」后回 Gemini 保存为 OpenFilmCut。');
  const child = spawn(runtime.node, [join(WORKBENCH_ROOT, 'src/city-cut.mjs'), ...(values['no-open'] ? ['--no-open'] : [])], {
    cwd: WORKBENCH_ROOT, stdio: 'inherit', windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    const stop = () => { if (!windows) child.kill('SIGTERM'); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    child.once('error', () => reject(Error('无法启动本机工程选择页。')));
    child.once('close', (code, signal) => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      process.exitCode = code ?? (signal ? 1 : 0);
      resolve();
    });
  });
}

try { await onboard(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
