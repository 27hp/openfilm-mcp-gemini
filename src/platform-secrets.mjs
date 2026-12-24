// @ts-check
/**
 * Cross-platform user-scoped secret storage for Windows (DPAPI) and macOS (Login Keychain).
 *
 * Security invariants:
 * 1. Secrets never touch argv, parent environment variables, status JSON, or plaintext files.
 * 2. On Windows, secrets are wrapped with CurrentUser DPAPI (`ngrok.dpapi`, `key.dpapi`).
 * 3. On macOS, secrets live in the user's Login Keychain via `/usr/bin/security` (`security -i`
 *    over private stdin pipe when writing, private stdout pipe when reading, buffer zeroed in `finally`);
 *    disk holds only non-secret marker / opaque key-ID files (`ngrok.keychain`, `key.keychain`, mode 0600)
 *    so UI status polling stays subprocess-free.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertInsideWorkbench } from './config.mjs';

export const KEYCHAIN_NGROK_SERVICE = 'com.openfilm.ai-workbench.ngrok';
export const KEYCHAIN_NGROK_ACCOUNT = 'authtoken';
export const KEYCHAIN_GRANT_SERVICE = 'com.openfilm.ai-workbench.grant-key';
export const NGROK_AUTHTOKEN_RE = /^[A-Za-z0-9_-]{24,200}$/;

const SAFE_ID_RE = /^[A-Za-z0-9._-]{3,128}$/;
const SAFE_SECRET_RE = /^[A-Za-z0-9_-]{16,256}$/;
const HEX_KEY_32_RE = /^[0-9a-f]{64}$/i;
const NGROK_DPAPI_FILENAME = 'ngrok.dpapi';
const NGROK_KEYCHAIN_FILENAME = 'ngrok.keychain';
const NGROK_KEYCHAIN_MARKER = 'keychain-v1\n';

function localFile(dir, name) {
  return assertInsideWorkbench({ data: dir }, join(dir, name));
}

export function writeMacKeychainSecret(service, account, secret, { execFn = execFileSync } = {}) {
  if (!SAFE_ID_RE.test(service) || !SAFE_ID_RE.test(account)) {
    throw Error('钥匙串服务标识无效。');
  }
  if (typeof secret !== 'string' || !SAFE_SECRET_RE.test(secret)) {
    throw Error('待写入钥匙串的凭据格式无效。');
  }
  const stdinCmd = `add-generic-password -U -a "${account}" -s "${service}" -w "${secret}"\n`;
  try {
    execFn('/usr/bin/security', ['-i'], {
      input: stdinCmd,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 8000,
      maxBuffer: 4096,
    });
  } catch {
    throw Error('macOS 钥匙串未能保存本机凭据，请确认当前登录用户的钥匙串已解锁。');
  }
}

export function readMacKeychainSecretBuffer(service, account, { execFn = execFileSync } = {}) {
  if (!SAFE_ID_RE.test(service) || !SAFE_ID_RE.test(account)) {
    throw Error('钥匙串服务标识无效。');
  }
  const out = execFn('/usr/bin/security', ['find-generic-password', '-a', account, '-s', service, '-w'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 8000,
    maxBuffer: 4096,
  });
  return Buffer.isBuffer(out) ? out : Buffer.from(String(out), 'utf8');
}

export function deleteMacKeychainSecret(service, account, { execFn = execFileSync } = {}) {
  if (!SAFE_ID_RE.test(service) || !SAFE_ID_RE.test(account)) return;
  try {
    execFn('/usr/bin/security', ['delete-generic-password', '-a', account, '-s', service], {
      stdio: 'ignore',
      timeout: 5000,
    });
  } catch {
    // Already absent or keychain unavailable during cleanup.
  }
}

function dpapiTransform(bytes, decrypt, { execFn = execFileSync, env = process.env } = {}) {
  const method = decrypt ? 'Unprotect' : 'Protect';
  const sysRoot = env.SystemRoot || 'C:\\Windows';
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$out=[Security.Cryptography.ProtectedData]::${method}($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Write([Convert]::ToBase64String($out))',
  ].join(';');
  try {
    const result = execFn(
      join(sysRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        input: bytes.toString('base64'),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 8000,
        maxBuffer: 8192,
        env: { ...env, PSModulePath: join(sysRoot, 'System32/WindowsPowerShell/v1.0/Modules') },
      },
    );
    return Buffer.from(result.toString('ascii'), 'base64');
  } catch {
    throw Error('Windows 未能保护本机授权，请检查当前用户。');
  }
}

export function hasStoredGrantKey(dir, { platform = process.platform } = {}) {
  if (platform === 'win32') return existsSync(localFile(dir, 'key.dpapi'));
  if (platform === 'darwin') return existsSync(localFile(dir, 'key.keychain'));
  return false;
}

export function ensureGrantMasterKey(dir, { platform = process.platform, execFn = execFileSync, env = process.env } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform === 'win32') {
    const keyPath = localFile(dir, 'key.dpapi');
    if (!existsSync(keyPath)) {
      const fresh = randomBytes(32);
      try {
        writeFileSync(keyPath, dpapiTransform(fresh, false, { execFn, env }), { flag: 'wx', mode: 0o600 });
      } finally {
        fresh.fill(0);
      }
    }
    const key = dpapiTransform(readFileSync(keyPath), true, { execFn, env });
    if (key.length !== 32) throw Error('授权存储不可用。');
    return key;
  }
  if (platform === 'darwin') {
    const idPath = localFile(dir, 'key.keychain');
    if (!existsSync(idPath)) {
      const keyId = `grant-${randomBytes(16).toString('hex')}`;
      const fresh = randomBytes(32);
      try {
        writeMacKeychainSecret(KEYCHAIN_GRANT_SERVICE, keyId, fresh.toString('hex'), { execFn });
        writeFileSync(idPath, `${keyId}\n`, { flag: 'wx', mode: 0o600 });
        return Buffer.from(fresh);
      } finally {
        fresh.fill(0);
      }
    }
    const keyId = readFileSync(idPath, 'utf8').trim();
    if (!SAFE_ID_RE.test(keyId)) throw Error('本机授权密钥标识已损坏，请忘记授权后重新连接。');
    let rawBuf;
    try {
      rawBuf = readMacKeychainSecretBuffer(KEYCHAIN_GRANT_SERVICE, keyId, { execFn });
      const hex = rawBuf.toString('ascii').trim();
      if (!HEX_KEY_32_RE.test(hex)) throw Error();
      return Buffer.from(hex, 'hex');
    } catch {
      throw Error('macOS 钥匙串中的本机授权密钥不可用，请点击「忘记授权」后重新连接。');
    } finally {
      rawBuf?.fill(0);
    }
  }
  throw Error('当前系统不支持本机持久化授权存储。');
}

export function forgetStoredGrantKey(dir, { platform = process.platform, execFn = execFileSync } = {}) {
  const keychainMarker = localFile(dir, 'key.keychain');
  if (platform === 'darwin' && existsSync(keychainMarker)) {
    try {
      const keyId = readFileSync(keychainMarker, 'utf8').trim();
      if (SAFE_ID_RE.test(keyId)) {
        deleteMacKeychainSecret(KEYCHAIN_GRANT_SERVICE, keyId, { execFn });
      }
    } catch {
      // Proceed to remove local marker anyway.
    }
  }
  rmSync(keychainMarker, { force: true });
  rmSync(localFile(dir, 'key.dpapi'), { force: true });
}

function windowsPowerShell(sysRoot) {
  return join(sysRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
}

function windowsPowerShellEnv(sysRoot, env) {
  return { ...env, PSModulePath: join(sysRoot, 'System32/WindowsPowerShell/v1.0/Modules') };
}

function writeAtomicFile(target, content, mode = 0o600) {
  const temp = `${target}.${randomBytes(8).toString('hex')}`;
  try {
    writeFileSync(temp, content, { flag: 'wx', mode });
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Encrypt a short ASCII secret with CurrentUser DPAPI using the exact format
 * `ConvertFrom-SecureString` writes (hex-encoded DPAPI blob), which is what
 * `configure-ngrok.ps1` produced and `localCredential()` reads back via
 * `ConvertTo-SecureString`. The secret travels only over stdin.
 */
export function sealWindowsSecret(secret, { execFn = execFileSync, env = process.env } = {}) {
  if (typeof secret !== 'string' || !secret || /[\r\n\0]/.test(secret)) {
    throw Error('待保护的本机凭据格式无效。');
  }
  const sysRoot = env.SystemRoot || 'C:\\Windows';
  const script = [
    "$ErrorActionPreference='Stop'",
    '$raw=[Console]::In.ReadToEnd()',
    '$secret=ConvertTo-SecureString $raw -AsPlainText -Force',
    'try { [Console]::Write((ConvertFrom-SecureString -SecureString $secret)) } finally { $secret.Dispose() }',
  ].join(';');
  try {
    const result = execFn(windowsPowerShell(sysRoot), ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: secret,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 8000,
      maxBuffer: 8192,
      env: windowsPowerShellEnv(sysRoot, env),
    });
    const sealed = (Buffer.isBuffer(result) ? result.toString('ascii') : String(result)).trim();
    if (!/^[0-9a-f]+$/i.test(sealed) || sealed.length % 2 !== 0 || sealed.length < 32) throw Error();
    return sealed;
  } catch {
    throw Error('Windows 未能保护本机 ngrok 凭据，请检查当前用户。');
  }
}

/** Decrypt a `ConvertFrom-SecureString` hex blob via CurrentUser DPAPI. Returns a zeroable Buffer. */
export function unsealWindowsSecret(sealed, { execFn = execFileSync, env = process.env } = {}) {
  const value = typeof sealed === 'string' ? sealed.trim() : '';
  if (!/^[0-9a-f]+$/i.test(value) || value.length % 2 !== 0 || value.length < 32) {
    throw Error('本机 ngrok 凭据不可用，请重新配置。');
  }
  const sysRoot = env.SystemRoot || 'C:\\Windows';
  const script = [
    "$ErrorActionPreference='Stop'",
    '$raw=[Console]::In.ReadToEnd()',
    '$secret=ConvertTo-SecureString $raw',
    '$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)',
    'try { [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secret.Dispose() }',
  ].join(';');
  try {
    const out = execFn(windowsPowerShell(sysRoot), ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: value,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 8000,
      maxBuffer: 4096,
      env: windowsPowerShellEnv(sysRoot, env),
    });
    return Buffer.isBuffer(out) ? out : Buffer.from(String(out), 'utf8');
  } catch {
    throw Error('本机 ngrok 凭据不可用，请重新配置。');
  }
}

export function hasNgrokCredential(dir, { platform = process.platform } = {}) {
  try {
    const name = platform === 'darwin' ? NGROK_KEYCHAIN_FILENAME : NGROK_DPAPI_FILENAME;
    const file = localFile(dir, name);
    const st = statSync(file, { throwIfNoEntry: false });
    return !!st && st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

/**
 * Persist the ngrok Authtoken where `localCredential()` expects it:
 * Windows CurrentUser DPAPI `%LOCALAPPDATA%/OpenFilmAIWorkbench/ngrok.dpapi`,
 * macOS Login Keychain (`com.openfilm.ai-workbench.ngrok` / `authtoken`) plus
 * the non-secret `ngrok.keychain` marker. The token is never in argv or logs.
 */
export function saveNgrokCredential(dir, token, { platform = process.platform, execFn = execFileSync, env = process.env } = {}) {
  if (typeof token !== 'string' || !NGROK_AUTHTOKEN_RE.test(token)) {
    throw Error('Authtoken 格式无效（应为 24~200 位字母、数字、下划线或短横线）。');
  }
  if (platform === 'win32') {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const sealed = sealWindowsSecret(token, { execFn, env });
    writeAtomicFile(localFile(dir, NGROK_DPAPI_FILENAME), sealed, 0o600);
    return;
  }
  if (platform === 'darwin') {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeMacKeychainSecret(KEYCHAIN_NGROK_SERVICE, KEYCHAIN_NGROK_ACCOUNT, token, { execFn });
    writeAtomicFile(localFile(dir, NGROK_KEYCHAIN_FILENAME), NGROK_KEYCHAIN_MARKER, 0o600);
    return;
  }
  throw Error('当前系统不支持本机持久化授权存储。');
}

/** Read and validate the ngrok Authtoken from the OS credential store. Server-side only. */
export function readNgrokCredential(dir, { platform = process.platform, execFn = execFileSync, env = process.env } = {}) {
  if (platform === 'win32') {
    let bytes;
    try {
      const sealed = readFileSync(localFile(dir, NGROK_DPAPI_FILENAME), 'ascii');
      bytes = unsealWindowsSecret(sealed, { execFn, env });
      const token = bytes.toString('ascii');
      if (!NGROK_AUTHTOKEN_RE.test(token)) throw Error();
      return token;
    } catch {
      throw Error('本机 ngrok 凭据不可用，请重新配置。');
    } finally {
      bytes?.fill(0);
    }
  }
  if (platform === 'darwin') {
    let bytes;
    try {
      bytes = readMacKeychainSecretBuffer(KEYCHAIN_NGROK_SERVICE, KEYCHAIN_NGROK_ACCOUNT, { execFn });
      const token = bytes.toString('ascii').trim();
      if (!NGROK_AUTHTOKEN_RE.test(token)) throw Error();
      return token;
    } catch {
      throw Error('本机 macOS 钥匙串中的 ngrok 凭据不可用，请重新运行「scripts/dev/首次配置运行环境.command」。');
    } finally {
      bytes?.fill(0);
    }
  }
  throw Error('当前系统不支持本机持久化授权存储。');
}

export function forgetNgrokCredential(dir, { platform = process.platform, execFn = execFileSync } = {}) {
  if (platform === 'darwin') {
    deleteMacKeychainSecret(KEYCHAIN_NGROK_SERVICE, KEYCHAIN_NGROK_ACCOUNT, { execFn });
  }
  rmSync(localFile(dir, NGROK_DPAPI_FILENAME), { force: true });
  rmSync(localFile(dir, NGROK_KEYCHAIN_FILENAME), { force: true });
}
