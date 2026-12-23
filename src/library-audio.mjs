import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPENFILM_DIR } from './config.mjs';
import { LIBRARY_FIELDS, SFX_FIELDS } from '../plugin/web-ai-bridge/core/capabilities.mjs';
import { isClipId, round } from '../plugin/web-ai-bridge/core/media.mjs';

const native = (relPath) => import(pathToFileURL(join(OPENFILM_DIR, relPath)).href);

const CID_RE = /^(?:sound|music)\/[a-z0-9][a-z0-9-]{0,120}$/i;
const SAFE_AUDIO_EXT_RE = /^\.(?:mp3|m4a|wav|ogg|flac|aac)$/i;

let cachedModulesPromise = null;

async function loadOpenfilmLibraryModules() {
  cachedModulesPromise ??= Promise.all([
    native('studio/server/library.mjs'),
    native('src/library-search.mjs'),
  ]).then(async ([libMod, searchMod]) => {
    await libMod.refreshCommunity().catch(() => {});
    return { libMod, searchMod };
  }).catch(() => null);
  return cachedModulesPromise;
}

/** Warm OpenFilm's Community v2 catalog cache once during project preflight (best-effort, non-blocking offline). */
export async function warmOpenfilmAudioLibrary() {
  const mods = await loadOpenfilmLibraryModules();
  if (!mods) return false;
  try {
    await mods.libMod.refreshCommunity().catch(() => {});
    const idx = mods.libMod.libraryIndex();
    return Array.isArray(idx?.items) && idx.items.some((it) => it.cat === 'sound' || it.cat === 'music');
  } catch {
    return false;
  }
}

export async function getOpenfilmAudioAdapter() {
  const mods = await loadOpenfilmLibraryModules();
  if (!mods) return null;
  const { libMod, searchMod } = mods;
  const isFreeAudio = (it) => Boolean(it && (it.cat === 'sound' || it.cat === 'music') && !it.credit);
  let idx = null;
  let hasItems = false;
  try {
    idx = libMod.libraryIndex();
    hasItems = Array.isArray(idx?.items) && idx.items.some(isFreeAudio);
    if (!hasItems) {
      await libMod.refreshCommunity().catch(() => {});
      idx = libMod.libraryIndex();
      hasItems = Array.isArray(idx?.items) && idx.items.some(isFreeAudio);
    }
  } catch {
    hasItems = false;
  }
  if (!hasItems) return null;

  let sfxCount = 0;
  let musicCount = 0;
  for (const it of idx.items) {
    if (!isFreeAudio(it)) continue;
    if (it.cat === 'sound') sfxCount += 1;
    else if (it.cat === 'music') musicCount += 1;
  }

  function findItemByIdOrCid(rawId) {
    if (typeof rawId !== 'string' || !rawId.trim()) return null;
    const cleaned = rawId.trim().replace(/^openfilm\//i, '');
    const curIdx = libMod.libraryIndex();
    const resolved = libMod.resolveLibraryId(cleaned) ?? cleaned;
    const item = curIdx.items.find((it) => (it.id === resolved || it.cid === cleaned) && isFreeAudio(it));
    return item ?? null;
  }

  function searchItems(kind, query, { duration, limit = 10 } = {}) {
    const cat = kind === 'music' ? 'music' : 'sound';
    const q = typeof query === 'string' ? query.trim().slice(0, 140) : '';
    if (!q) return [];
    const found = searchMod.findInLibrary(cat, q, {
      ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}),
      limit,
    });
    return found.map((entry) => entry.item).filter(isFreeAudio);
  }

  async function fetchItemFile(libraryItemId) {
    return libMod.fetchLibrary(libraryItemId);
  }

  return {
    supported: true,
    counts: { sfx: sfxCount, music: musicCount, license: 'CC0-1.0' },
    findItemByIdOrCid,
    searchItems,
    fetchItemFile,
  };
}

function destRelPathForItem(item) {
  const rawBase = basename(String(item.id || item.cid || 'audio'));
  const ext = extname(rawBase).toLowerCase();
  const safeExt = SAFE_AUDIO_EXT_RE.test(ext) ? ext : '.m4a';
  const rawStem = (ext ? rawBase.slice(0, -ext.length) : rawBase)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 88) || 'library-audio';
  const stem = /^(?:community-(?:sound|music)-|library-)/i.test(rawStem) ? rawStem : `library-${rawStem}`;
  return `assets/${stem}${safeExt}`;
}

function sanitizeCandidate(item) {
  const cid = typeof item.cid === 'string' && CID_RE.test(item.cid) ? item.cid : null;
  const dur = round(Math.max(0.05, Number(item.durationMs || 0) / 1000));
  const rawName = String(item.name?.['zh-CN'] || item.name?.en || cid || 'audio')
    .replace(/["\\]/g, '')
    .slice(0, 60);
  const out = {
    ...(cid ? { cid } : {}),
    name: rawName,
    kind: item.cat === 'music' ? 'music' : 'sfx',
    dur,
  };
  if (Number.isFinite(item.bpm) && item.bpm > 0) out.bpm = Math.round(item.bpm);
  if (Number.isFinite(item.energy) && item.energy > 0) out.energy = item.energy;
  if (item.loop === true) out.loop = true;
  return out;
}

/**
 * Resolve `op: 'sfx'`, `op: 'library'`, and direct `clip.src: 'sound/...' | 'music/...'` references
 * before running pure-JS `compilePlan`.
 *
 * Returns `{ ok: false, errors }` on validation failure, or
 * `{ ok: true, rewrittenOps, virtualFiles, libraryImports, libraryMatches, searchOnly }`.
 */
export function preprocessLibraryOps(ops, existingFiles, adapter) {
  if (!Array.isArray(ops)) return { ok: true, rewrittenOps: ops, virtualFiles: [], libraryImports: [], libraryMatches: [], searchOnly: false };

  const hasLibraryUsage = ops.some((op) => {
    if (!op || typeof op !== 'object') return false;
    if (op.op === 'sfx' || op.op === 'library') return true;
    if (op.op === 'insert' && op.clip && typeof op.clip.src === 'string' && CID_RE.test(op.clip.src.trim())) return true;
    return false;
  });

  if (!hasLibraryUsage) {
    return { ok: true, rewrittenOps: ops, virtualFiles: [], libraryImports: [], libraryMatches: [], searchOnly: false };
  }

  if (!adapter?.supported) {
    return {
      ok: false,
      errors: ['当前本机 OpenFilm 尚未同步内置音效与音乐库目录，请先打开一次 OpenFilm 桌面版素材库后再试。'],
    };
  }

  const existingByPath = new Set((existingFiles ?? []).map((f) => f.path));
  /** @type {Map<string, { item: any, destPath: string, dur: number }>} */
  const aliasMap = new Map();
  /** @type {Map<string, { itemId: string, cid: string | null, destPath: string, dur: number }>} */
  const importsByDest = new Map();
  /** @type {Map<string, { path: string, kind: 'audio', durationMs: number }>} */
  const virtualByDest = new Map();
  const libraryMatches = [];
  const rewrittenOps = [];
  const errors = [];
  let nonLibraryOpCount = 0;

  function registerResolved(refLabel, item, alternatives = []) {
    const destPath = destRelPathForItem(item);
    const dur = round(Math.max(0.05, Number(item.durationMs || 0) / 1000));
    if (!existingByPath.has(destPath)) {
      importsByDest.set(destPath, {
        itemId: item.id,
        cid: typeof item.cid === 'string' ? item.cid : null,
        destPath,
        dur,
      });
      virtualByDest.set(destPath, {
        path: destPath,
        kind: 'audio',
        durationMs: Math.max(50, Number(item.durationMs) || Math.round(dur * 1000)),
      });
    }
    const candidates = alternatives
      .filter((alt) => alt && alt.id !== item.id)
      .slice(0, 8)
      .map(sanitizeCandidate);
    libraryMatches.push({
      ref: refLabel,
      ...sanitizeCandidate(item),
      ...(candidates.length ? { candidates } : {}),
    });
    return { destPath, dur };
  }

  function resolveCidOrQuery({ opLabel, kind, cid, query, sec }) {
    if (cid !== undefined && cid !== null && cid !== '') {
      if (typeof cid !== 'string' || !CID_RE.test(cid.trim())) {
        errors.push(`${opLabel}：cid 格式应为 'sound/名称' 或 'music/名称'。`);
        return null;
      }
      const item = adapter.findItemByIdOrCid(cid.trim());
      if (!item) {
        const guessKind = cid.trim().toLowerCase().startsWith('music/') ? 'music' : 'sfx';
        const guessWords = cid.trim().split('/')[1]?.replace(/-/g, ' ') || '';
        const suggestions = adapter.searchItems(guessKind, guessWords, { duration: sec, limit: 5 })
          .map((s) => `${s.cid} (${round((s.durationMs || 0) / 1000)}s)`)
          .filter(Boolean);
        const hint = suggestions.length
          ? `相近可用项：${suggestions.join(', ')}`
          : '可改传 query 关键词从内置音效/音乐库自动匹配';
        errors.push(`${opLabel}：未找到内置音频 '${cid.trim()}'。${hint}。`);
        return null;
      }
      const slugWords = (item.cid || '').split('/')[1]?.replace(/-/g, ' ') || '';
      const alts = query ? adapter.searchItems(kind, query, { duration: sec, limit: 9 }) : adapter.searchItems(item.cat === 'music' ? 'music' : 'sfx', slugWords, { duration: sec, limit: 6 });
      return { item, alternatives: alts };
    }

    if (typeof query === 'string' && query.trim()) {
      const matches = adapter.searchItems(kind, query.trim(), { duration: sec, limit: 9 });
      if (!matches.length) {
        errors.push(`${opLabel}：内置库未匹配到与该关键词相符的${kind === 'music' ? '配乐' : '音效'}，请换用更通用的英文或中文词（如 'whoosh'、'impact boom'、'shutter'、'riser'、'ambient'）。`);
        return null;
      }
      return { item: matches[0], alternatives: matches.slice(1, 9) };
    }

    errors.push(`${opLabel}：请提供 cid（如 'sound/whoosh'）或 query 搜索关键词。`);
    return null;
  }

  for (let i = 0; i < ops.length; i++) {
    const raw = ops[i];
    if (!raw || typeof raw !== 'object') {
      nonLibraryOpCount += 1;
      rewrittenOps.push(raw);
      continue;
    }

    const opNum = i + 1;
    if (raw.op === 'library') {
      const badField = Object.keys(raw).find((k) => !LIBRARY_FIELDS.includes(k));
      if (badField) {
        errors.push(`ops[${i}].${badField}: 不支持的字段（允许：${LIBRARY_FIELDS.join(', ')}）`);
        continue;
      }
      if (!isClipId(raw.id)) {
        errors.push(`第 ${opNum} 项 library 操作：id 需以英文字母开头，仅含英文字母、数字、下划线或短横线。`);
        continue;
      }
      if (aliasMap.has(raw.id)) {
        errors.push(`第 ${opNum} 项 library 操作：id '${raw.id}' 重复定义。`);
        continue;
      }
      const kind = raw.kind === undefined ? (typeof raw.cid === 'string' && raw.cid.toLowerCase().startsWith('music/') ? 'music' : 'sfx') : raw.kind;
      if (!['sfx', 'sound', 'music'].includes(kind)) {
        errors.push(`第 ${opNum} 项 library 操作：kind 仅支持 'sfx' 或 'music'。`);
        continue;
      }
      const sec = raw.sec === undefined ? undefined : Number(raw.sec);
      if (sec !== undefined && !(Number.isFinite(sec) && sec >= 0.05 && sec <= 600)) {
        errors.push(`第 ${opNum} 项 library 操作：sec 需为 0.05 到 600 之间的秒数。`);
        continue;
      }
      const resolved = resolveCidOrQuery({
        opLabel: `第 ${opNum} 项 library 操作 (${raw.id})`,
        kind: kind === 'music' ? 'music' : 'sfx',
        cid: raw.cid,
        query: raw.query,
        sec,
      });
      if (!resolved) continue;
      const reg = registerResolved(raw.id, resolved.item, resolved.alternatives);
      aliasMap.set(raw.id, { item: resolved.item, ...reg });
      continue;
    }

    if (raw.op === 'sfx') {
      nonLibraryOpCount += 1;
      const badField = Object.keys(raw).find((k) => !SFX_FIELDS.includes(k));
      if (badField) {
        errors.push(`ops[${i}].${badField}: 不支持的字段（允许：${SFX_FIELDS.join(', ')}）`);
        continue;
      }
      if (!isClipId(raw.id)) {
        errors.push(`第 ${opNum} 项 sfx 操作：id 需唯一且以英文字母开头，仅含英文字母、数字、下划线或短横线。`);
        continue;
      }
      const hasTrack = raw.track !== undefined;
      const hasNewTrack = raw.newTrack !== undefined;
      if (hasTrack === hasNewTrack) {
        errors.push(`第 ${opNum} 项 sfx 操作：请指定 track（已有音频轨号）或 newTrack（新建音频轨号），二选一。`);
        continue;
      }
      const at = Number(raw.at ?? 0);
      if (!Number.isFinite(at) || at < 0) {
        errors.push(`第 ${opNum} 项 sfx 操作：at 需为大于等于 0 的成片秒数。`);
        continue;
      }
      let askedDur;
      if (raw.duration !== undefined) {
        askedDur = Number(raw.duration);
        if (!Number.isFinite(askedDur) || askedDur < 0.05 || askedDur > 600) {
          errors.push(`第 ${opNum} 项 sfx 操作：duration 需为 0.05 到 600 之间的秒数。`);
          continue;
        }
      }
      const kind = typeof raw.cid === 'string' && raw.cid.toLowerCase().startsWith('music/') ? 'music' : 'sfx';
      const resolved = resolveCidOrQuery({
        opLabel: `第 ${opNum} 项 sfx 操作 (${raw.id})`,
        kind,
        cid: raw.cid,
        query: raw.query,
        sec: askedDur,
      });
      if (!resolved) continue;
      const reg = registerResolved(raw.id, resolved.item, resolved.alternatives);
      const effectiveDur = askedDur !== undefined ? round(Math.min(askedDur, reg.dur)) : reg.dur;
      const clip = {
        id: raw.id,
        src: reg.destPath,
        time: [0, Math.max(0.05, effectiveDur)],
        ...(raw.volume !== undefined ? { volume: raw.volume } : {}),
        ...(raw.fade !== undefined ? { fade: raw.fade } : {}),
        ...(raw.volumeKeys !== undefined ? { volumeKeys: raw.volumeKeys } : {}),
        ...(raw.speed !== undefined ? { speed: raw.speed } : {}),
      };
      rewrittenOps.push({
        op: 'insert',
        clip,
        at,
        ...(hasTrack ? { track: raw.track } : { newTrack: raw.newTrack }),
      });
      continue;
    }

    nonLibraryOpCount += 1;
    if (raw.op === 'insert' && raw.clip && typeof raw.clip === 'object' && typeof raw.clip.src === 'string') {
      const srcTrimmed = raw.clip.src.trim();
      if (aliasMap.has(srcTrimmed)) {
        const mapped = aliasMap.get(srcTrimmed);
        const nextClip = {
          ...raw.clip,
          src: mapped.destPath,
          ...(raw.clip.time === undefined ? { time: [0, mapped.dur] } : {}),
        };
        rewrittenOps.push({ ...raw, clip: nextClip });
        continue;
      }
      if (CID_RE.test(srcTrimmed) && !existingByPath.has(srcTrimmed)) {
        const kind = srcTrimmed.toLowerCase().startsWith('music/') ? 'music' : 'sfx';
        const resolved = resolveCidOrQuery({
          opLabel: `第 ${opNum} 项 insert 操作`,
          kind,
          cid: srcTrimmed,
        });
        if (!resolved) continue;
        const reg = registerResolved(raw.clip.id || srcTrimmed, resolved.item, resolved.alternatives);
        const nextClip = {
          ...raw.clip,
          src: reg.destPath,
          ...(raw.clip.time === undefined ? { time: [0, reg.dur] } : {}),
        };
        rewrittenOps.push({ ...raw, clip: nextClip });
        continue;
      }
    }

    rewrittenOps.push(raw);
  }

  if (errors.length) {
    return { ok: false, errors: [...new Set(errors)] };
  }

  return {
    ok: true,
    rewrittenOps,
    virtualFiles: [...virtualByDest.values()],
    libraryImports: [...importsByDest.values()],
    libraryMatches,
    searchOnly: nonLibraryOpCount === 0 && libraryMatches.length > 0,
  };
}
