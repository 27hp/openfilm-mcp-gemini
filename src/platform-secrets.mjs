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
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertInsideWorkbench } from './config.mjs';

export const KEYCHAIN_NGROK_SERVICE = 'com.openfilm.ai-workbench.ngrok';
export const KEYCHAIN_NGROK_ACCOUNT = 'authtoken';
export const KEYCHAIN_GRANT_SERVICE = 'com.openfilm.ai-workbench.grant-key';

const SAFE_ID_RE = /^[A-Za-z0-9._-]{3,128}$/;
const SAFE_SECRET_RE = /^[A-Za-z0-9_-]{16,256}$/;
const HEX_KEY_32_RE = /^[0-9a-f]{64}$/i;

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
