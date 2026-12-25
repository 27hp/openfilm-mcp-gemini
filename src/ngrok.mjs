import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { inflateRawSync } from 'node:zlib';
import { WorkbenchError, errorDetails } from './i18n/errors.mjs';
import { currentLocale } from './i18n/node.mjs';
import { assertInsideWorkbench, WORKBENCH_ROOT, workbenchSettingsDir } from './config.mjs';
import { geminiRedirect } from './mcp-oidc.mjs';
import {
  forgetNgrokCredential,
  hasNgrokCredential,
  readNgrokCredential,
  saveNgrokCredential,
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
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-Command', command],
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

function defaultVerifyNgrokSignature(binaryPath, platform = process.platform) {
  if (platform === 'win32') return verifyAuthenticodeNgrok(binaryPath);
  if (platform === 'darwin') return verifyMacCodesignNgrok(binaryPath);
  return false;
}

/**
 * Verify a candidate ngrok binary by pinned SHA-256 or official ngrok, Inc. code signature.
 * Results are cached by content hash so UI status polling stays cheap.
 */
export function verifyNgrokCandidate(binaryPath, {
  platform = process.platform,
  checkSignature,
  digests = KNOWN_DIGESTS,
} = {}) {
  try {
    if (!existsSync(binaryPath)) return { verified: false, sha256: null, verifiedBy: null };
    const sha256 = createHash('sha256').update(readFileSync(binaryPath)).digest('hex');
    if (digests.has(sha256)) {
      verifiedDigestCache.add(sha256);
      return { verified: true, sha256, verifiedBy: 'sha256' };
    }
    if (verifiedDigestCache.has(sha256)) return { verified: true, sha256, verifiedBy: 'signature' };
    if (rejectedDigestCache.has(sha256)) return { verified: false, sha256, verifiedBy: null };
    const check = checkSignature ?? ((path) => defaultVerifyNgrokSignature(path, platform));
    if (check(binaryPath)) {
      verifiedDigestCache.add(sha256);
      return { verified: true, sha256, verifiedBy: 'signature' };
    }
    rejectedDigestCache.add(sha256);
    return { verified: false, sha256, verifiedBy: null };
  } catch {
    return { verified: false, sha256: null, verifiedBy: null };
  }
}

export function isVerifiedNgrokBinary(binaryPath = exe, options = {}) {
  return verifyNgrokCandidate(binaryPath, options).verified;
}

function settings() {
  return workbenchSettingsDir();
}

const NGROK_DOMAIN_FILE = 'ngrok.domain';
export function validateNgrokDomain(value) {
  const domain = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ngrok-free\.(?:dev|app)$/.test(domain) ? domain : null;
}
export function savedNgrokDomain(dir = settings()) {
  try { return validateNgrokDomain(readFileSync(join(dir, NGROK_DOMAIN_FILE), 'utf8')); } catch { return null; }
}
export function saveNgrokDomain(value, dir = settings()) {
  if (typeof value === 'string' && !value.trim()) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    rmSync(assertInsideWorkbench({ data: dir }, join(dir, NGROK_DOMAIN_FILE)), { force: true });
    return '';
  }
  const domain = validateNgrokDomain(value);
  if (!domain) throw Error('ngrok 固定域名格式无效。');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = assertInsideWorkbench({ data: dir }, join(dir, NGROK_DOMAIN_FILE));
  const temp = `${path}.${randomUUID()}`;
  try {
    writeFileSync(temp, domain, { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
  return domain;
}

function credentialMarkerPath(dir = settings(), platform = process.platform) {
  return join(dir, platform === 'darwin' ? 'ngrok.keychain' : 'ngrok.dpapi');
}

function setupScriptHint(platform = process.platform) {
  return platform === 'darwin' ? 'scripts/dev/首次配置运行环境.command' : 'scripts/dev/首次配置运行环境.cmd';
}

export function hasNgrok() {
  try { return existsSync(credentialMarkerPath()) && isVerifiedNgrokBinary(exe); }
  catch { return false; }
}

export function checkAgent() {
  assertInsideWorkbench({data:runtime},exe);
  const hint = setupScriptHint();
  if (!isVerifiedNgrokBinary(exe))
    throw Error(`本机缺少已校验的 ngrok，请先双击运行「${hint}」。`);
  if (!existsSync(credentialMarkerPath()))
    throw Error(`请先在本机配置 ngrok Authtoken（可双击「${hint}」）。`);
}

// Receive the user's OS-protected credential (Windows DPAPI or macOS Keychain) through a private pipe.
// Never put it in argv, the parent environment, helper status, config, or diagnostic output.
export function localCredential({ dir = settings(), platform = process.platform, execFn = execFileSync, env = process.env } = {}) {
  return readNgrokCredential(dir, { platform, execFn, env });
}

export function ngrokOrigin(line) {
  try {
    const item = JSON.parse(line);
    if (typeof item.url === 'string' && hostname.test(item.url) && /^started (tunnel|endpoint)$/i.test(item.msg)) return item.url;
  } catch { /* Non-JSON diagnostics must never reach the caller. */ }
  return null;
}

export function startNgrok(localUrl, configPath, { domain = process.env.OPENFILM_NGROK_DOMAIN || savedNgrokDomain() } = {}) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(localUrl)) throw Error('需要本机回环地址。');
  checkAgent();
  assertInsideWorkbench({data:runtime},configPath);
  writeFileSync(configPath, 'version: 3\nagent:\n  web_addr: false\n  update_check: false\n', {flag:'wx'});
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|windir|SystemDrive|LOCALAPPDATA|USERPROFILE|HOME|USER|LOGNAME|PATH|TMP|TEMP|TMPDIR|ProgramData|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(key)));
  env.NGROK_AUTHTOKEN = localCredential();
  const safeDomain = domain ? validateNgrokDomain(domain) : null;
  if (domain && !safeDomain) throw Error('ngrok 固定域名格式无效。');
  const args = ['http', localUrl, ...(safeDomain ? ['--url', `https://${safeDomain}`] : []), '--config',configPath,'--inspect=false','--log=stdout','--log-format=json'];
  const child = spawn(exe, args,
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

// --- Web-triggered setup: status, official signed download, and OS credential save/delete ---

const MAX_NGROK_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const MAX_NGROK_BINARY_BYTES = 128 * 1024 * 1024;
const NGROK_OFFICIAL_BASE = 'https://bin.equinox.io/c/bNyj1mQVY4c';

export function ngrokDownloadUrls({ platform = process.platform, arch = process.arch } = {}) {
  if (platform === 'win32') {
    return [
      `${NGROK_OFFICIAL_BASE}/ngrok-v3-stable-windows-amd64.zip`,
      `${NGROK_OFFICIAL_BASE}/ngrok-v3-3.39.17-windows-amd64.zip`,
    ];
  }
  if (platform === 'darwin') {
    const ngrokArch = arch === 'arm64' ? 'arm64' : 'amd64';
    return [`${NGROK_OFFICIAL_BASE}/ngrok-v3-stable-darwin-${ngrokArch}.zip`];
  }
  return [];
}

const MAX_SYSTEM_CONFIG_BYTES = 64 * 1024;

function settingsFor(platform, env, home) {
  try { return workbenchSettingsDir({ platform, env, home }); } catch { return undefined; }
}

function systemConfigPaths(platform, env, home) {
  if (platform === 'win32') {
    return [[env.LOCALAPPDATA, 'ngrok'], [env.USERPROFILE, '.ngrok2'], [env.APPDATA, 'ngrok']]
      .filter(([base]) => base).map(([base, dir]) => join(base, dir, 'ngrok.yml'));
  }
  if (platform === 'darwin') {
    return ['Library/Application Support/ngrok', '.config/ngrok', '.ngrok2']
      .map(dir => join(home, dir, 'ngrok.yml'));
  }
  return [];
}

function systemNgrokToken(candidates) {
  for (const path of candidates) {
    let fd, buffer;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SYSTEM_CONFIG_BYTES) continue;
      fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > MAX_SYSTEM_CONFIG_BYTES) continue;
      buffer = Buffer.alloc(MAX_SYSTEM_CONFIG_BYTES + 1);
      let count = 0;
      while (count < buffer.length) {
        const n = readSync(fd, buffer, count, buffer.length - count, null);
        if (!n) break;
        count += n;
      }
      if (count > MAX_SYSTEM_CONFIG_BYTES) continue;
      const yaml = buffer.toString('utf8', 0, count).replace(/^\uFEFF/, '');
      buffer.fill(0);
      let agentIndent = 0;
      let inAgent = false;
      const matches = [];
      for (const line of yaml.split(/\r?\n/)) {
        if (/^ *(?:#|$)/.test(line)) continue;
        const indent = /^ */.exec(line)[0].length;
        if (!indent) {
          inAgent = /^agent: *(?:#.*)?$/.test(line);
          agentIndent = 0;
        } else if (inAgent && !agentIndent) agentIndent = indent;
        const field = /^( *)authtoken: +(?:([A-Za-z0-9_-]{24,200})|'([A-Za-z0-9_-]{24,200})'|"([A-Za-z0-9_-]{24,200})")(?: +#.*| *)$/.exec(line);
        if (field && (!indent || (inAgent && indent === agentIndent))) matches.push(field[2] ?? field[3] ?? field[4]);
      }
      if (matches.length === 1) return matches[0];
    } catch { /* Candidate details stay local. */ }
    finally {
      buffer?.fill(0);
      if (fd !== undefined) closeSync(fd);
    }
  }
  return null;
}

export function importSystemNgrokToken({
  platform = process.platform, env = process.env, home = homedir(),
  candidatePaths = systemConfigPaths(platform, env, home), dir = settingsFor(platform, env, home), execFn,
} = {}) {
  try {
    const token = dir && systemNgrokToken(candidatePaths);
    if (token) {
      saveNgrokCredential(dir, token, { platform, env, execFn });
      return { ok: true };
    }
  } catch { /* Storage errors may include private details. */ }
  return { ok: false, error: '无法导入本机 ngrok 配置，请使用本机安全输入框。' };
}

/** Status for the web controller/UI. Exposes only the presence of a usable system config. */
export function ngrokSetupStatus({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  candidatePaths = systemConfigPaths(platform, env, home),
  dir = settingsFor(platform, env, home),
  runtimeDir = runtime,
  checkSignature,
  digests,
} = {}) {
  const supported = platform === 'win32' || platform === 'darwin';
  const binaryPath = ngrokBinaryPath({ platform, runtimeDir });
  let binaryReady = false;
  if (supported) {
    try {
      binaryReady = isVerifiedNgrokBinary(binaryPath, { platform, checkSignature, digests });
    } catch {
      binaryReady = false;
    }
  }
  const credentialReady = supported && !!dir && hasNgrokCredential(dir, { platform });
  return {
    supported,
    platform,
    binaryReady,
    credentialReady,
    ready: supported && binaryReady && credentialReady,
    systemConfigDetected: supported && Boolean(systemNgrokToken(candidatePaths)),
  };
}

/** Delete the saved Authtoken from the OS credential store and remove its non-secret marker. */
export function forgetNgrokAuthtoken({ dir = settings(), platform = process.platform, execFn = execFileSync } = {}) {
  try {
    forgetNgrokCredential(dir, { platform, execFn });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '删除 ngrok 凭据失败。' };
  }
}

function isSafeZipEntryName(name) {
  if (!name || name.includes('\0') || name.includes('\\')) return false;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  const isDir = name.endsWith('/');
  const parts = (isDir ? name.slice(0, -1) : name).split('/');
  if (!parts.length) return false;
  return parts.every((part) => part && part !== '.' && part !== '..');
}

function findEndOfCentralDirectory(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw Error('下载的 ngrok 压缩包无效。');
}

/**
 * Safely extract only the official `ngrok.exe` / `ngrok` entry from a zip buffer to a fixed
 * destination path. Every entry name is validated (no zip-slip, absolute paths, backslashes,
 * dot segments or symlinks) before anything is written.
 */
export function extractNgrokBinaryFromZip(zipBuffer, destPath, {
  platform = process.platform,
  maxBytes = MAX_NGROK_BINARY_BYTES,
} = {}) {
  if (!Buffer.isBuffer(zipBuffer)) throw Error('下载的 ngrok 压缩包无效。');
  if (typeof destPath !== 'string' || !destPath) throw Error('ngrok 安装路径无效。');
  const expectedName = platform === 'win32' ? 'ngrok.exe' : platform === 'darwin' ? 'ngrok' : null;
  if (!expectedName) throw Error('当前系统不支持自动安装 ngrok。');
  const eocd = findEndOfCentralDirectory(zipBuffer);
  const totalEntries = zipBuffer.readUInt16LE(eocd + 10);
  const cdSize = zipBuffer.readUInt32LE(eocd + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocd + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw Error('不支持的 ngrok 压缩包格式。');
  }
  if (totalEntries === 0 || cdOffset + cdSize > zipBuffer.length) throw Error('下载的 ngrok 压缩包无效。');
  let offset = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let target = null;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > cdEnd || zipBuffer.readUInt32LE(offset) !== 0x02014b50) {
      throw Error('下载的 ngrok 压缩包无效。');
    }
    const flags = zipBuffer.readUInt16LE(offset + 8);
    const method = zipBuffer.readUInt16LE(offset + 10);
    const compressedSize = zipBuffer.readUInt32LE(offset + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(offset + 24);
    const nameLen = zipBuffer.readUInt16LE(offset + 28);
    const extraLen = zipBuffer.readUInt16LE(offset + 30);
    const commentLen = zipBuffer.readUInt16LE(offset + 32);
    const externalAttrs = zipBuffer.readUInt32LE(offset + 38);
    const localOffset = zipBuffer.readUInt32LE(offset + 42);
    const nameEnd = offset + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdEnd) throw Error('下载的 ngrok 压缩包无效。');
    const name = zipBuffer.subarray(offset + 46, nameEnd).toString('utf8');
    if (!isSafeZipEntryName(name)) throw Error('ngrok 压缩包包含不安全的路径。');
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) throw Error('ngrok 压缩包包含不安全的符号链接。');
    if (flags & 1) throw Error('ngrok 压缩包包含加密条目。');
    if (name === expectedName) {
      if (target) throw Error('ngrok 压缩包包含重复的安装文件。');
      if (method !== 0 && method !== 8) throw Error('不支持的 ngrok 压缩包压缩格式。');
      if (compressedSize > maxBytes || uncompressedSize > maxBytes) throw Error('ngrok 安装文件过大。');
      if (localOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
        throw Error('下载的 ngrok 压缩包无效。');
      }
      const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
      const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
      const localNameEnd = localOffset + 30 + localNameLen;
      if (localNameEnd > zipBuffer.length) throw Error('下载的 ngrok 压缩包无效。');
      if (zipBuffer.subarray(localOffset + 30, localNameEnd).toString('utf8') !== name) {
        throw Error('下载的 ngrok 压缩包无效。');
      }
      const dataStart = localNameEnd + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > zipBuffer.length) throw Error('下载的 ngrok 压缩包无效。');
      const compressed = zipBuffer.subarray(dataStart, dataEnd);
      let data;
      if (method === 0) {
        if (compressedSize !== uncompressedSize) throw Error('下载的 ngrok 压缩包无效。');
        data = Buffer.from(compressed);
      } else {
        try {
          data = inflateRawSync(compressed, { maxOutputLength: maxBytes });
        } catch {
          throw Error('下载的 ngrok 压缩包无效。');
        }
        if (data.length !== uncompressedSize) throw Error('下载的 ngrok 压缩包无效。');
      }
      target = data;
    }
    offset = nameEnd + extraLen + commentLen;
  }
  if (!target) throw Error('ngrok 压缩包中缺少安装文件。');
  const resolvedDest = resolve(destPath);
  mkdirSync(dirname(resolvedDest), { recursive: true, mode: 0o700 });
  writeFileSync(resolvedDest, target, { flag: 'wx', mode: platform === 'darwin' ? 0o755 : 0o600 });
  return { path: resolvedDest, bytes: target.length };
}

function abortError() {
  const error = Error('已取消下载。');
  error.name = 'AbortError';
  return error;
}

function reportProgress(onProgress, event) {
  try { onProgress?.(event); } catch { /* UI progress callbacks must never break setup. */ }
}

async function fetchNgrokZip(url, { fetchFn, signal, onProgress, maxBytes }) {
  const response = await fetchFn(url, signal ? { signal } : {});
  if (!response || !response.ok) {
    throw Object.assign(Error(`ngrok 下载失败（HTTP ${response?.status ?? 'unknown'}）。`), { code: 'download_failed' });
  }
  const totalHeader = response.headers?.get?.('content-length');
  const total = totalHeader && /^\d+$/.test(totalHeader) ? Number(totalHeader) : null;
  if (total !== null && total > maxBytes) {
    throw Object.assign(Error('ngrok 下载文件过大。'), { code: 'download_failed' });
  }
  const chunks = [];
  let received = 0;
  let lastPercent = -1;
  const report = (force = false) => {
    const percent = total ? Math.min(100, Math.floor((received / total) * 100)) : null;
    if (!force && percent !== null && percent === lastPercent) return;
    lastPercent = percent ?? lastPercent;
    reportProgress(onProgress, { phase: 'download', url, received, total, percent });
  };
  const throwIfAborted = () => { if (signal?.aborted) throw abortError(); };
  throwIfAborted();
  report(true);
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    try {
      for (;;) {
        throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = Buffer.from(value);
        received += chunk.length;
        if (received > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore cancel errors */ }
          throw Object.assign(Error('ngrok 下载文件过大。'), { code: 'download_failed' });
        }
        chunks.push(chunk);
        report();
      }
    } finally {
      try { reader.releaseLock?.(); } catch { /* ignore */ }
    }
  } else {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) throw Object.assign(Error('ngrok 下载文件过大。'), { code: 'download_failed' });
    received = buf.length;
    chunks.push(buf);
    report(true);
  }
  throwIfAborted();
  report(true);
  return Buffer.concat(chunks, received);
}

/**
 * Download the official ngrok zip for this platform, verify it by pinned SHA-256 or official
 * code signature (reject unverified binaries), and install it to the workbench runtime path.
 * Returns `{ ok: true, binaryPath, ... }` or `{ ok: false, code, error, ... }`.
 */
export async function downloadNgrok({
  onProgress,
  signal,
  platform = process.platform,
  arch = process.arch,
  runtimeDir = runtime,
  fetchFn = globalThis.fetch,
  checkSignature,
  digests,
  urls = ngrokDownloadUrls({ platform, arch }),
  maxBytes = MAX_NGROK_DOWNLOAD_BYTES,
  maxBinaryBytes = MAX_NGROK_BINARY_BYTES,
} = {}) {
  if (platform !== 'win32' && platform !== 'darwin') {
    return { ok: false, code: 'unsupported_platform', error: '当前系统不支持自动安装 ngrok。' };
  }
  if (!Array.isArray(urls) || urls.length === 0) {
    return { ok: false, code: 'download_failed', error: '没有可用的 ngrok 下载地址。' };
  }
  if (typeof fetchFn !== 'function') {
    return { ok: false, code: 'download_failed', error: '当前环境不支持下载 ngrok。' };
  }
  const destPath = ngrokBinaryPath({ platform, runtimeDir });
  try {
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  } catch {
    return { ok: false, code: 'install_failed', error: '无法创建 ngrok 安装目录。' };
  }
  let lastCode = 'download_failed';
  let lastError = '未能下载并校验官方 ngrok。';
  const attempts = [];
  for (const url of urls) {
    if (signal?.aborted) return { ok: false, aborted: true, code: 'aborted', error: '已取消下载。' };
    const id = randomUUID();
    const tempZip = join(runtimeDir, `ngrok-download-${id}.zip`);
    const tempExtract = join(runtimeDir, `ngrok-extract-${id}`);
    const staged = join(runtimeDir, `.ngrok-install-${id}${platform === 'win32' ? '.exe' : ''}`);
    try {
      const zipBuffer = await fetchNgrokZip(url, { fetchFn, signal, onProgress, maxBytes });
      if (signal?.aborted) throw abortError();
      writeFileSync(tempZip, zipBuffer, { flag: 'wx', mode: 0o600 });
      reportProgress(onProgress, { phase: 'verify', url, received: zipBuffer.length, total: zipBuffer.length, percent: 100 });
      mkdirSync(tempExtract, { recursive: true, mode: 0o700 });
      const candidate = join(tempExtract, platform === 'win32' ? 'ngrok.exe' : 'ngrok');
      const extracted = extractNgrokBinaryFromZip(zipBuffer, candidate, { platform, maxBytes: maxBinaryBytes });
      reportProgress(onProgress, { phase: 'extract', url, received: zipBuffer.length, total: zipBuffer.length, percent: 100 });
      const verification = verifyNgrokCandidate(candidate, { platform, checkSignature, digests });
      if (!verification.verified) {
        lastCode = 'verify_failed';
        lastError = '下载的 ngrok 未通过官方 SHA-256 或代码签名校验，已拒绝安装。';
        attempts.push({ url, error: lastError });
        continue;
      }
      if (signal?.aborted) throw abortError();
      try {
        renameSync(candidate, staged);
        rmSync(destPath, { force: true });
        renameSync(staged, destPath);
      } catch {
        throw Object.assign(Error('无法写入 ngrok 安装文件，请先关闭正在运行的 ngrok 后重试。'), { code: 'install_failed' });
      }
      if (platform === 'darwin') {
        try {
          spawnSync('/usr/bin/xattr', ['-d', 'com.apple.quarantine', destPath], { stdio: 'ignore', timeout: 3000 });
        } catch { /* quarantine attribute may not exist */ }
      }
      reportProgress(onProgress, {
        phase: 'done',
        url,
        received: zipBuffer.length,
        total: zipBuffer.length,
        percent: 100,
        binaryPath: destPath,
      });
      return {
        ok: true,
        binaryPath: destPath,
        platform,
        url,
        bytes: extracted.bytes,
        sha256: verification.sha256,
        verifiedBy: verification.verifiedBy,
      };
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        return { ok: false, aborted: true, code: 'aborted', error: '已取消下载。' };
      }
      lastCode = err?.code || 'download_failed';
      lastError = err instanceof Error ? err.message : '下载 ngrok 失败。';
      attempts.push({ url, error: lastError });
    } finally {
      rmSync(tempZip, { force: true });
      rmSync(tempExtract, { recursive: true, force: true });
      rmSync(staged, { force: true });
    }
  }
  return { ok: false, code: lastCode, error: lastError, attempts };
}

/**
 * Open the native, local-only credential dialog. The token is entered directly
 * into PowerShell DPAPI or macOS Keychain setup code and never crosses the
 * browser `/control` request, Agent context, argv, or environment.
 */
export function openNgrokCredentialDialog({
  platform = process.platform,
  root = WORKBENCH_ROOT,
  spawnFn = spawn,
} = {}) {
  const locale = currentLocale();
  const failure = (code, errorCode) => ({ ok: false, code, ...errorDetails(new WorkbenchError(errorCode, {}, locale), locale) });
  const isWindows = platform === 'win32';
  const isMac = platform === 'darwin';
  if (!isWindows && !isMac) {
    return Promise.resolve(failure('unsupported_platform', 'NGROK_CREDENTIAL_UNSUPPORTED'));
  }
  const script = join(root, 'scripts', isWindows ? 'configure-ngrok.ps1' : 'configure-ngrok-mac.sh');
  const command = isWindows
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/bin/bash';
  const args = isWindows
    ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', script]
    : [script, '--dialog-only'];
  const launchFailed = failure('launch_failed', 'NGROK_DIALOG_FAILED');
  const env = { OPENFILM_LOCALE: locale };
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(command, args, {
        cwd: root,
        windowsHide: true,
        stdio: 'ignore',
        env,
      });
    } catch {
      resolve(launchFailed);
      return;
    }
    child.once('error', () => resolve(launchFailed));
    child.once('exit', (code) => {
      if (code === 0) return resolve({ ok: true });
      if (code === 2) return resolve({ ok: false, code: 'cancelled' });
      resolve(failure('setup_failed', 'NGROK_CREDENTIAL_SAVE_FAILED'));
    });
    child.unref();
  });
}
