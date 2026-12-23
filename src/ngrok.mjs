import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { assertInsideWorkbench, WORKBENCH_ROOT, workbenchSettingsDir } from './config.mjs';
import { geminiRedirect } from './mcp-oidc.mjs';
import {
  KEYCHAIN_NGROK_ACCOUNT,
  KEYCHAIN_NGROK_SERVICE,
  readMacKeychainSecretBuffer,
} from './platform-secrets.mjs';

const runtime = join(WORKBENCH_ROOT, 'tests', '.tmp', 'ngrok-runtime');
export const ngrokBinaryPath = ({ platform = process.platform, runtimeDir = runtime } = {}) =>
  join(runtimeDir, platform === 'win32' ? 'ngrok.exe' : 'ngrok');
const exe = ngrokBinaryPath();
// Signed Windows x64 ngrok 3.39.16 / 3.39.17+, verified by pinned SHA-256 or official ngrok, Inc. code signature.
const KNOWN_DIGESTS = new Set([
  '34864cb39e1b7652f1047bcf812630617e2c90066df9fcd67659c6d9ec9bb4b4', // 3.39.16 win32-x64
  '4b1a4bdc018073281a6980de25fd0cd60b4fb203330ac7a5b5bb99d2310acedc', // 3.39.17 win32-x64
]);
const verifiedDigestCache = new Set(KNOWN_DIGESTS);
const rejectedDigestCache = new Set();
const hostname = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ngrok-free\.(?:dev|app)$/;

function verifyAuthenticodeNgrok(binaryPath) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return false;
  const command = [
    "$ErrorActionPreference='Stop'",
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:OPENFILM_NGROK_EXE',
    '$subj = [string]$sig.SignerCertificate.Subject',
    "if ($sig.Status -eq 'Valid' -and $subj -match 'CN=\"?ngrok,\\s*Inc\\.\"?') { [Console]::Write('VALID') }",
  ].join(';');
  try {
    const out = execFileSync(
      join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', command],
      {
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 4096,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { SystemRoot: process.env.SystemRoot, OPENFILM_NGROK_EXE: binaryPath },
      },
    );
    return out.trim() === 'VALID';
  } catch {
    return false;
  }
}

export function verifyMacCodesignNgrok(binaryPath, { spawnSyncFn = spawnSync } = {}) {
  try {
    const verifyRes = spawnSyncFn('/usr/bin/codesign', ['--verify', '--strict', binaryPath], {
      timeout: 8000,
      stdio: 'ignore',
    });
    if (!verifyRes || verifyRes.status !== 0) return false;
    const infoRes = spawnSyncFn('/usr/bin/codesign', ['-dv', '--verbose=2', binaryPath], {
      timeout: 8000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!infoRes || infoRes.status !== 0) return false;
    const details = `${infoRes.stdout ?? ''}\n${infoRes.stderr ?? ''}`;
    return /Authority=Developer ID Application:\s*ngrok,?\s*Inc\.?/i.test(details);
  } catch {
    return false;
  }
}

function defaultVerifyNgrokSignature(binaryPath) {
  if (process.platform === 'win32') return verifyAuthenticodeNgrok(binaryPath);
  if (process.platform === 'darwin') return verifyMacCodesignNgrok(binaryPath);
  return false;
}

export function isVerifiedNgrokBinary(binaryPath = exe, { checkSignature = defaultVerifyNgrokSignature } = {}) {
  try {
    if (!existsSync(binaryPath)) return false;
    const hash = createHash('sha256').update(readFileSync(binaryPath)).digest('hex');
    if (verifiedDigestCache.has(hash)) return true;
    if (rejectedDigestCache.has(hash)) return false;
    if (checkSignature(binaryPath)) {
      verifiedDigestCache.add(hash);
      return true;
    }
    rejectedDigestCache.add(hash);
    return false;
  } catch {
    return false;
  }
}

function settings() {
  return workbenchSettingsDir();
}

function credentialMarkerPath(dir = settings(), platform = process.platform) {
  return join(dir, platform === 'darwin' ? 'ngrok.keychain' : 'ngrok.dpapi');
}

function setupScriptHint(platform = process.platform) {
  return platform === 'darwin' ? '首次配置运行环境.command' : '首次配置运行环境.cmd';
}

export function hasNgrok() {
  try { return existsSync(credentialMarkerPath()) && isVerifiedNgrokBinary(exe); }
  catch { return false; }
}

export function checkAgent() {
  assertInsideWorkbench({data:runtime},exe);
  const hint = setupScriptHint();
  if (!isVerifiedNgrokBinary(exe))
    throw Error(`本机缺少已校验的 ngrok，请先双击运行根目录「${hint}」。`);
  if (!existsSync(credentialMarkerPath()))
    throw Error(`请先在本机配置 ngrok Authtoken（可双击「${hint}」）。`);
}

// Receive the user's OS-protected credential (Windows DPAPI or macOS Keychain) through a private pipe.
// Never put it in argv, the parent environment, helper status, config, or diagnostic output.
function localCredential() {
  if (process.platform === 'darwin') {
    let bytes;
    try {
      bytes = readMacKeychainSecretBuffer(KEYCHAIN_NGROK_SERVICE, KEYCHAIN_NGROK_ACCOUNT);
      const token = bytes.toString('ascii').trim();
      if (!/^[A-Za-z0-9_-]{24,200}$/.test(token)) throw Error();
      return token;
    } catch {
      throw Error('本机 macOS 钥匙串中的 ngrok 凭据不可用，请重新运行「首次配置运行环境.command」。');
    } finally {
      bytes?.fill(0);
    }
  }
  const command = [
    "$ErrorActionPreference='Stop'",
    "$env:PSModulePath=Join-Path $PSHOME 'Modules'",
    "$file=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OpenFilmAIWorkbench\\ngrok.dpapi'",
    '$secret=ConvertTo-SecureString ([IO.File]::ReadAllText($file))',
    '$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)',
    'try {[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))} finally {[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr);$secret.Dispose()}',
  ].join(';');
  try {
    const bytes = execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',command], { windowsHide:true, timeout:8000, maxBuffer:4096, stdio:['ignore','pipe','ignore'] });
    try {
      const token = bytes.toString('ascii');
      if (!/^[A-Za-z0-9_-]{24,200}$/.test(token)) throw Error();
      return token;
    } finally { bytes.fill(0); }
  } catch { throw Error('本机 ngrok 凭据不可用，请重新配置。'); }
}

export function ngrokOrigin(line) {
  try {
    const item = JSON.parse(line);
    if (typeof item.url === 'string' && hostname.test(item.url) && /^started (tunnel|endpoint)$/i.test(item.msg)) return item.url;
  } catch { /* Non-JSON diagnostics must never reach the caller. */ }
  return null;
}

export function startNgrok(localUrl, configPath) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(localUrl)) throw Error('需要本机回环地址。');
  checkAgent();
  assertInsideWorkbench({data:runtime},configPath);
  writeFileSync(configPath, 'version: 3\nagent:\n  web_addr: false\n  update_check: false\n', {flag:'wx'});
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|windir|SystemDrive|LOCALAPPDATA|USERPROFILE|HOME|USER|LOGNAME|PATH|TMP|TEMP|TMPDIR|ProgramData|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(key)));
  env.NGROK_AUTHTOKEN = localCredential();
  const child = spawn(exe, ['http',localUrl,'--config',configPath,'--inspect=false','--log=stdout','--log-format=json'],
    {windowsHide:true, cwd:runtime, env, stdio:['ignore','pipe','pipe']});
  delete env.NGROK_AUTHTOKEN;
  return child;
}

export function waitForNgrok(child, timeout = 35000) {
  return new Promise((resolve,reject) => {
    let code = '';
    const fail = () => { clearTimeout(timer); reject(new Error(code || 'ngrok_failed')); };
    const timer = setTimeout(fail,timeout);
    child.once('error',fail);
    child.once('exit',fail);
    for (const stream of [child.stdout, child.stderr]) {
      const reader = createInterface({input:stream});
      reader.on('line',line => {
        const found = line.match(/\bERR_NGROK_\d{1,8}\b/);
        if (found) code = found[0];
        const url = ngrokOrigin(line);
        if (url) { clearTimeout(timer); resolve(url); }
      });
    }
  });
}

// A redirect URI identifies a registered OAuth client. Cache only after a successful
// token exchange, never cache the grant, and never reuse it on another hostname.
export function redirectCache(dir = settings(), registration = 'synthetic') {
  if (!['synthetic','project'].includes(registration)) throw Error('未知的连接器类型。');
  const suffix = registration === 'project' ? '.project.redirect' : '.redirect';
  const file = origin => {
    if (!hostname.test(origin)) throw Error('需要已核验的 ngrok 固定域名。');
    return assertInsideWorkbench({data:dir},join(dir,new URL(origin).hostname + suffix));
  };
  return {
    read(origin) {
      try { return geminiRedirect(readFileSync(file(origin),'utf8')); } catch { return null; }
    },
    save(origin,uri) {
      const path = file(origin);
      const temp = path + '.' + randomUUID();
      try {
        writeFileSync(temp,geminiRedirect(uri),{flag:'wx',mode:0o600});
        renameSync(temp,path);
      } finally { rmSync(temp,{force:true}); }
    },
  };
}
