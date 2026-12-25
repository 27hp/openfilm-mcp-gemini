// One local OS user (Windows DPAPI or macOS Login Keychain), one pinned issuer/callback/scope/fixture.
// Only opaque token and grant state survives. Browser sessions, codes and approvals do not.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { assertInsideWorkbench, oidcRuntimeEntry, workbenchSettingsDir } from './config.mjs';
import {
  ensureGrantMasterKey,
  forgetStoredGrantKey,
  hasStoredGrantKey,
} from './platform-secrets.mjs';

export const grantSeconds = 30 * 86400;
const hash = value => createHash('sha256').update(value).digest('hex');
const durable = new Set(['Grant','AccessToken','RefreshToken','Client']);
function folder() {
  return join(workbenchSettingsDir(), 'TrailerCreative');
}
function localFile(dir, name) { return assertInsideWorkbench({data:dir},join(dir,name)); }

export function forgetGrants(dir = folder()) {
  // Removing the OS-protected data key also invalidates any previous encrypted rows.
  forgetStoredGrantKey(dir);
  for (const name of ['grants.db','grants.db-journal','grants.db-wal','grants.db-shm'])
    rmSync(localFile(dir,name),{force:true});
}
export const hasGrants = (dir = folder()) => hasStoredGrantKey(dir) && existsSync(localFile(dir,'grants.db'));
const sqlite = () => createRequire(import.meta.url)('node:sqlite').DatabaseSync;

// Only the dedicated launcher checks this. An empty DB from a cancelled setup
// must never opt the user into an automatic connection.
export function canResume(dir = folder()) {
  if (!hasGrants(dir)) return false;
  let db;
  try {
    const DatabaseSync = sqlite();
    db = new DatabaseSync(localFile(dir,'grants.db'), {readOnly:true});
    return !!db.prepare(`SELECT 1 FROM grants r JOIN grants g ON g.id=r.owner
      WHERE r.kind='RefreshToken' AND g.kind='Grant' AND min(r.expiry,g.expiry)>? LIMIT 1`).get(Date.now());
  } catch { return false; } finally { db?.close(); }
}

export async function openGrantStore(binding, dir = folder(), fallbackBinding = null, { legacyDirs = [], resolveClient = null } = {}) {
  const { createMemoryAdapter } = await import(pathToFileURL(oidcRuntimeEntry('adapters/memory_adapter.js')).href);
  const transient = createMemoryAdapter();
  const namespace = hash(JSON.stringify(binding));
  const fallbackNamespace = fallbackBinding ? hash(JSON.stringify(fallbackBinding)) : null;
  mkdirSync(dir,{recursive:true,mode:0o700});
  const key = ensureGrantMasterKey(dir);
  if (key.length !== 32) throw Error('授权存储不可用。');
  const DatabaseSync = sqlite();
  const db = new DatabaseSync(localFile(dir,'grants.db'));
  db.exec('PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expiry INTEGER NOT NULL, value BLOB NOT NULL, kind TEXT NOT NULL)');
  db.prepare('DELETE FROM grants WHERE expiry <= ?').run(Date.now());
  const lookup = (model,id,ns=namespace) => hash(JSON.stringify([ns,model,id]));
  function put(model,id,payload,expiry) {
    const index = lookup(model,id);
    const owner = model === 'Client'
      ? index
      : lookup('Grant',model==='Grant' ? id : payload.grantId);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(Buffer.from(index));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)),cipher.final()]);
    db.prepare('INSERT OR REPLACE INTO grants VALUES (?,?,?,?,?)').run(index,owner,expiry,Buffer.concat([nonce,cipher.getAuthTag(),encrypted]),payload.consumed ? 'used' : model);
    if (model !== 'Client' && typeof payload?.clientId === 'string') {
      db.prepare("UPDATE grants SET expiry = max(expiry, ?) WHERE id = ? AND kind = 'Client'")
        .run(expiry, lookup('Client', payload.clientId));
    }
  }
  function getAt(ns, model, id) {
    const index = lookup(model, id, ns);
    const row = db.prepare('SELECT expiry,value FROM grants WHERE id=? AND expiry>?').get(index,Date.now());
    if (!row) return;
    const b = Buffer.from(row.value);
    const decipher = createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
    decipher.setAAD(Buffer.from(index));
    decipher.setAuthTag(b.subarray(12,28));
    return {expiry:row.expiry,payload:JSON.parse(Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]))};
  }
  function get(model,id) {
    return getAt(namespace, model, id) ?? (fallbackNamespace ? getAt(fallbackNamespace, model, id) : undefined);
  }
  const revoke = id => {
    db.prepare('DELETE FROM grants WHERE owner=?').run(lookup('Grant',id));
    if (fallbackNamespace) db.prepare('DELETE FROM grants WHERE owner=?').run(lookup('Grant',id,fallbackNamespace));
  };
  const hasResumable = () => !!db.prepare(`SELECT 1 FROM grants r JOIN grants g ON g.id=r.owner
    WHERE r.kind='RefreshToken' AND g.kind='Grant' AND min(r.expiry,g.expiry)>? LIMIT 1`).get(Date.now());
  if (!hasResumable() && Array.isArray(legacyDirs) && legacyDirs.length) {
    const now = Date.now();
    for (const legacyDir of legacyDirs) {
      if (!legacyDir || legacyDir === dir || !canResume(legacyDir)) continue;
      let legacyKey;
      let legacyDb;
      try {
        legacyKey = ensureGrantMasterKey(legacyDir);
        if (legacyKey.length !== 32) continue;
        legacyDb = new DatabaseSync(localFile(legacyDir, 'grants.db'), { readOnly: true });
        const rows = legacyDb.prepare('SELECT id, expiry, value, kind FROM grants WHERE expiry > ?').all(now);
        const decoded = [];
        for (const row of rows) {
          const b = Buffer.from(row.value);
          if (b.length < 28) continue;
          const decipher = createDecipheriv('aes-256-gcm', legacyKey, b.subarray(0, 12));
          decipher.setAAD(Buffer.from(row.id));
          decipher.setAuthTag(b.subarray(12, 28));
          const payload = JSON.parse(Buffer.concat([decipher.update(b.subarray(28)), decipher.final()]).toString('utf8'));
          const model = row.kind === 'used' ? payload?.kind : row.kind;
          if (!durable.has(model)) continue;
          const itemId = model === 'Client' ? payload?.client_id : payload?.jti;
          if (typeof itemId !== 'string' || !itemId) continue;
          if (model !== 'Grant' && model !== 'Client' && (typeof payload?.grantId !== 'string' || !payload.grantId)) continue;
          decoded.push({ model, itemId, payload, expiry: row.expiry });
        }
        const grantIds = new Set(decoded.filter((item) => item.model === 'Grant').map((item) => item.itemId));
        const hasLiveRefresh = decoded.some((item) => item.model === 'RefreshToken' && !item.payload.consumed && grantIds.has(item.payload.grantId));
        if (!hasLiveRefresh) continue;
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const item of decoded) {
            put(item.model, item.itemId, item.payload, item.expiry);
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        if (hasResumable()) break;
      } catch {
        // Ignore unreadable legacy grant stores without logging sensitive fields.
      } finally {
        legacyDb?.close();
        legacyKey?.fill(0);
      }
    }
  }
  const adapter = model => {
    const memory = transient(model);
    if (!durable.has(model)) {
      const remove = memory.revokeByGrantId.bind(memory);
      memory.revokeByGrantId = async id => { revoke(id); await remove(id); };
      return memory;
    }
    if (model === 'Client') {
      // Unapproved dynamic registrations stay in transient memory only and never touch disk.
      // Only local physical operator approval promotes a dynamic client via persistClient().
      return {
        async upsert(id, payload) {
          await memory.upsert(id, payload, grantSeconds);
        },
        async find(id) {
          const found = (await memory.find(id)) ?? get('Client', id)?.payload;
          if (found) return found;
          if (resolveClient && hasResumable()) return resolveClient(id);
          return undefined;
        },
        async destroy(id) {
          await memory.destroy(id);
          db.prepare('DELETE FROM grants WHERE id=?').run(lookup('Client', id));
        },
        async consume(id) {
          await memory.consume(id);
        },
        async revokeByGrantId() {},
      };
    }
    return {
      async upsert(id,payload,ttl) {
        if (!Number.isFinite(ttl) || ttl<=0) throw Error('授权期限无效。');
        put(model,id,payload,Date.now()+1000*Math.min(ttl,grantSeconds));
      },
      async find(id) { return get(model,id)?.payload; },
      async destroy(id) {
        if (model==='Grant') revoke(id);
        else {
          db.prepare('DELETE FROM grants WHERE id=?').run(lookup(model,id));
          if (fallbackNamespace) db.prepare('DELETE FROM grants WHERE id=?').run(lookup(model,id,fallbackNamespace));
        }
      },
      async consume(id) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const row = get(model,id);
          if (!row || row.payload.consumed) throw Error('凭据已使用。');
          put(model,id,{...row.payload,consumed:Math.floor(Date.now()/1000)},row.expiry);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
      },
      async revokeByGrantId(id) { revoke(id); await transient('AuthorizationCode').revokeByGrantId(id); },
    };
  };
  return {
    adapter,
    persistClient(id, payload) {
      if (typeof id === 'string' && id && payload && typeof payload === 'object') {
        put('Client', id, payload, Date.now() + 1000 * grantSeconds);
      }
    },
    clear() { db.exec('DELETE FROM grants'); },
    close() { db.close();key.fill(0); },
  };
}
