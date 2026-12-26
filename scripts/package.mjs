// Builds the deliverable ZIP with UTF-8 file names (Windows' Compress-Archive garbles Chinese names in its entry
// headers). No dependencies: a small ZIP writer (deflate, CRC-32, UTF-8 flag).
//   node scripts/package.mjs  →  ../dist/openfilm-ai-workbench-<version>.zip
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'openfilm-ai-workbench';
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const OUT_DIR = resolve(ROOT, '..', 'dist');
const OUT = join(OUT_DIR, `${NAME}-${VERSION}.zip`);
export const SKIP_DIRS = new Set(['data', 'dist', 'node_modules', '.git']);
export const SKIP_REL_DIRS = new Set(['tests/.tmp', 'docs/tutorial-assets']);
export const SKIP_FILES = new Set(['launcher.lock', 'docs/e2e-results.json', 'docs/handoff-results.json']);
const OIDC_MODULES = 'runtime/oidc/node_modules';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | (Math.floor(d.getSeconds() / 2) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

/** @returns {string[]} relative paths with forward slashes */
export function collect(dir = ROOT, rel = '') {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const relPath = rel ? `${rel}/${ent.name}` : ent.name;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      const bundledDependency = relPath === OIDC_MODULES || relPath.startsWith(OIDC_MODULES + '/');
      if ((SKIP_DIRS.has(ent.name) && !bundledDependency) || SKIP_REL_DIRS.has(relPath)) continue;
      out.push(...collect(full, relPath));
    } else if (ent.isFile()) {
      if (SKIP_FILES.has(ent.name) || SKIP_FILES.has(relPath) || /^(?:\.env(?:\.|$))|\.(?:log|pem|key|p12|pfx|jwks?|dpapi|keychain|db(?:-wal|-shm|-journal)?|redirect|local\.json)$/i.test(ent.name)) continue;
      out.push(relPath);
    }
  }
  return out.sort();
}

function buildPackage() {
  if (!existsSync(join(ROOT, OIDC_MODULES, 'oidc-provider/lib/index.js'))) {
    throw Error('Run npm run package to install the locked OAuth runtime before packaging.');
  }
  const files = collect(ROOT);
  /** @type {Buffer[]} */
  const chunks = [];
  /** @type {{ name: Buffer, crc: number, csize: number, usize: number, offset: number, time: number, date: number, method: number, mode: number }[]} */
  const central = [];
  let offset = 0;

  const isUnixExecutable = (relPath) => /\.(?:command|sh)$/i.test(relPath);

  for (const rel of files) {
    const full = join(ROOT, rel);
    const execScript = isUnixExecutable(rel);
    const rawData = readFileSync(full);
    const data = execScript
      ? Buffer.from(rawData.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
      : rawData;
    const name = Buffer.from(`${NAME}/${rel}`, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const { time, date } = dosTime(statSync(full).mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);        // version needed
    local.writeUInt16LE(0x0800, 6);    // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, body);
    central.push({
      name,
      crc,
      csize: body.length,
      usize: data.length,
      offset,
      time,
      date,
      method,
      mode: execScript ? 0o100755 : 0o100644,
    });
    offset += local.length + name.length + body.length;
  }

  const centralStart = offset;
  for (const e of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(0x031e, 4);        // made by: Unix, v3.0
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(0x0800, 8);        // UTF-8 names
    h.writeUInt16LE(e.method, 10);
    h.writeUInt16LE(e.time, 12);
    h.writeUInt16LE(e.date, 14);
    h.writeUInt32LE(e.crc, 16);
    h.writeUInt32LE(e.csize, 20);
    h.writeUInt32LE(e.usize, 24);
    h.writeUInt16LE(e.name.length, 28);
    h.writeUInt32LE((e.mode << 16) >>> 0, 38); // Unix file mode (0755 for .command/.sh, 0644 otherwise)
    h.writeUInt32LE(e.offset, 42);
    chunks.push(h, e.name);
    offset += h.length + e.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  chunks.push(end);

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT, Buffer.concat(chunks));
  console.log(`${OUT}\n${files.length} files, ${(statSync(OUT).size / 1024).toFixed(1)} KB`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  buildPackage();
}
