// @ts-check
/**
 * A plan checked and made into OpenFilm's own edit operations (plugins/film/server/ops.mjs), then tried on a copy of
 * the film with OpenFilm's own `applyOps` before anything is written. Nothing is written unless every check passes:
 *
 *   - its form: a known operation each, known fields only, numbers that are numbers (a strict whitelist: no raw
 *     `fields`, `keyframes`, attributes or arbitrary HTML/script injection);
 *   - what it names: files of the project (by asset id or path), clips of the film;
 *   - the project and revision it was made for (`stale` says the film moved on since the snapshot);
 *   - the film it makes: no clip of a locked track changed or added, in and out points inside the file, speeds and
 *     volumes in range, no two clips overlapping on a track, stills with a length.
 *
 * Pure: the film library's `applyOps` is given (`env.applyOps`), so the page and the tests run the very same code.
 */
import {
  END_TOLERANCE, SPEED_MAX, SPEED_MIN,
  assetId, clipFade, clipIds, clipKind, clipLength, clipSpeed, fileKind, findClip, isClipId, newClipId, normalizeFilmSrc, round, stable, trackKind,
} from './media.mjs';
import {
  ALL_TRANSITIONS, BUILTIN_ASSET_SRCS, BUILTIN_TEXT_SRC, BUILTIN_WHITE_SRC,
  CLIP_FIELDS as CLIP_FIELD_LIST, CODE_DIRS, CODE_FILE_MAX_BYTES, FIT_MODES,
  PAGE_FIELDS, PROP_NAMES as PROP_NAME_LIST,
  SET_FIELDS as SET_FIELD_LIST, TEXT_ALIGN, TEXT_DATA_PROPS, TEXT_FIELDS,
  TEXT_FONTS, TEXT_IN, TEXT_LOOP, TEXT_OUT, TEXT_POSITIONS,
  TRACK_FIELDS as TRACK_FIELD_LIST, TRANSITION_DEFAULT_DURATION, TRANSITION_FIELDS,
  TRANSITION_MAX_DURATION, TRANSITION_MIN_DURATION,
  isEditableCodePath, normalizeCodePath, resolveTextFont, resolveTransition,
} from './capabilities.mjs';

const MAX_OPS = 2000;
const TRACK_FIELDS = new Set(TRACK_FIELD_LIST);
const PROP_NAMES = new Set(PROP_NAME_LIST);
const SET_FIELDS = new Set(SET_FIELD_LIST);
const CLIP_FIELDS = new Set(CLIP_FIELD_LIST);
const INSERT_OUTER_FIELDS = new Set(['op', 'clip', 'from', 'at', 'track', 'newTrack', 'after']);
const BUILTIN_SRCS = new Set(BUILTIN_ASSET_SRCS);
const VOLUME_MAX = 10;
const REST_MIN_SEC = 0.04;
const ADJACENT_TOLERANCE = 0.002;
const SAFE_KEY_RE = /^[A-Za-z_][\w-]{0,40}$/;

/** Derive a unique clip id guaranteed to stay within OpenFilm's 64-char clip id limit. */
function derivedClipId(/** @type {string} */ base, /** @type {string} */ suffix, /** @type {Set<string>} */ used) {
  const cleanSuffix = suffix.replace(/[^A-Za-z0-9_-]+/g, '');
  const maxBase = Math.max(1, 64 - cleanSuffix.length - 1);
  let stem = base.slice(0, maxBase);
  if (!/^[A-Za-z]/.test(stem)) stem = 'c' + stem.slice(0, Math.max(0, maxBase - 1));
  let candidate = `${stem}-${cleanSuffix}`;
  if (!used.has(candidate)) return candidate;
  let n = 2;
  while (true) {
    const tail = `-${cleanSuffix}-${n}`;
    candidate = `${stem.slice(0, Math.max(1, 64 - tail.length))}${tail}`;
    if (!used.has(candidate)) return candidate;
    n++;
  }
}

const SAFE_COLOR_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+|1\.0+))?\s*\)|hsla?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+|1\.0+))?\s*\)|transparent|none|white|black|red|green|blue|yellow|orange|purple|pink|cyan|magenta|gray|grey|gold|silver|navy|teal|lime|aqua|maroon|olive|coral|crimson|indigo|violet|ivory|beige|khaki|salmon|tomato|turquoise|chocolate)$/i;

const SHADOW_PRESETS = Object.freeze({
  none: 'none',
  soft: '0 4px 16px rgba(0, 0, 0, 0.65)',
  hard: '3px 3px 0 rgba(0, 0, 0, 0.85)',
  glow: '0 0 18px rgba(255, 255, 255, 0.75)',
  outline: '0 2px 6px rgba(0, 0, 0, 0.9)',
});

const SHADOW_LEN_RE = /^-?\d+(?:\.\d+)?(?:px|em|rem)?$/i;

/** @typedef {{ id: string, path: string, kind: string, dur?: number, audioSeconds?: number, w?: number, h?: number }} Asset */
/**
 * @typedef {{
 *   code: string,
 *   path: string,
 *   opIndex?: number,
 *   op?: string,
 *   field?: string,
 *   allowed?: readonly string[],
 *   expected?: string,
 *   reason?: string,
 *   misplaced?: 'inside_clip' | 'outside_clip',
 *   clip?: string,
 *   min?: number,
 *   max?: number,
 * }} ErrorDetail
 */
/**
 * @typedef {{ projectId: string, rev: string | null, film: any, assets: readonly Asset[], applyOps: (film: any, ops: any[]) => any }} Env
 * `film`: the film as read now (null: none yet, an empty one); `rev`: its revision.
 */

class Wrong extends Error {
  /** @param {string} message @param {ErrorDetail | null} [detail] */
  constructor(message, detail = null) {
    super(message);
    this.detail = detail;
  }
}

const num = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v);
const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));
const empty = () => ({ stage: { w: 1920, h: 1080 }, tracks: [] });
const safeFieldName = (/** @type {unknown} */ k) => (typeof k === 'string' && SAFE_KEY_RE.test(k) ? k : undefined);
const safeClipName = (/** @type {unknown} */ id) => (isClipId(id) ? id : undefined);
const roundHalf = (/** @type {number} */ v) => Math.round(v * 2) / 2;

/** Keys of `o` not in `allowed`, said as an error with a sanitized field-level detail. */
function onlyKeys(
  /** @type {any} */ o,
  /** @type {Set<string> | readonly string[]} */ allowed,
  /** @type {string} */ where,
  /** @type {{ basePath: string, opIndex?: number, op?: string, clipOuterCheck?: boolean, clipInnerCheck?: boolean }} */ ctx,
) {
  const set = allowed instanceof Set ? allowed : new Set(allowed);
  const extra = Object.keys(o).filter((k) => !set.has(k));
  if (!extra.length) return;
  const field = safeFieldName(extra[0]);
  const path = field ? `${ctx.basePath}.${field}` : ctx.basePath;
  /** @type {'inside_clip' | 'outside_clip' | undefined} */
  let misplaced;
  if (ctx.clipInnerCheck && extra.some((k) => k === 'at' || k === 'track' || k === 'newTrack' || k === 'after')) {
    misplaced = 'inside_clip';
  } else if (ctx.clipOuterCheck && extra.some((k) => CLIP_FIELDS.has(k))) {
    misplaced = 'outside_clip';
  }
  throw new Wrong(`${where} 含有不支持的字段：${extra.join(', ')}`, {
    code: 'UNSUPPORTED_FIELD',
    path,
    ...(ctx.opIndex != null ? { opIndex: ctx.opIndex } : {}),
    ...(ctx.op ? { op: ctx.op } : {}),
    ...(field ? { field } : {}),
    ...(misplaced ? { misplaced } : {}),
    allowed: [...set],
  });
}

/** A style the film may carry: CSS only, no addresses, nothing that places the picture (SPEC §1). @param {unknown} v */
function checkStyle(v, /** @type {string} */ where, /** @type {string} */ path = 'style', /** @type {number | undefined} */ opIndex) {
  if (v === null) return;
  if (typeof v !== 'string' || v.length > 1000) {
    throw new Wrong(`${where} 的 style 必须是不超过 1000 字的 CSS 文本`, {
      code: 'INVALID_VALUE', path, ...(opIndex != null ? { opIndex } : {}), expected: '不超过 1000 字的 CSS 声明文本',
    });
  }
  if (/[<>{}]|url\s*\(|expression\s*\(|@import|javascript:/i.test(v)) {
    throw new Wrong(`${where} 的 style 含有不允许的内容（url()、尖括号、花括号等）`, {
      code: 'UNSAFE_STYLE', path, ...(opIndex != null ? { opIndex } : {}), reason: 'style 禁止包含 url()、@import、expression()、javascript:、尖括号或花括号',
    });
  }
  if (/(^|;)\s*(position|inset|transform|translate|scale|rotate|z-index|visibility|display|margin[\w-]*|left|top|right|bottom|width|height|transition(?:-[\w-]+)?)\s*:/i.test(v)) {
    throw new Wrong(`${where} 的 style 不能设置布局/变换或 CSS transition 属性（位置请用 box，动画请在 HTML 页面内编写或用 transition 操作）`, {
      code: 'UNSAFE_STYLE', path, ...(opIndex != null ? { opIndex } : {}), reason: '片段 style 支持 mix-blend-mode、backdrop-filter、filter、opacity、clip-path、border-radius 等合成属性，禁止设置 position/inset/transform/translate/scale/rotate/z-index/visibility/display/margin/left/top/width/height/transition（位置请用 box）',
    });
  }
}

const utf8Encoder = new TextEncoder();

function checkPageSize(/** @type {unknown} */ v, /** @type {string} */ where, /** @type {string} */ path, /** @type {number | undefined} */ opIndex) {
  if (v === null) return;
  const s = /** @type {any} */ (v);
  if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some((k) => k !== 'w' && k !== 'h')
      || !Number.isInteger(s.w) || !Number.isInteger(s.h) || s.w < 1 || s.w > 8192 || s.h < 1 || s.h > 8192) {
    throw new Wrong(`${where} 的 size 必须是 {"w": 1~8192 整数, "h": 1~8192 整数}`, {
      code: 'INVALID_VALUE', path, ...(opIndex != null ? { opIndex } : {}), expected: '{"w": 整数像素, "h": 整数像素}（1~8192）',
    });
  }
}

/** Strip harmless W3C XML/SVG/MathML namespace URIs before scanning for external network dependencies. */
function hasExternalNetworkUrl(/** @type {string} */ text) {
  const cleaned = text
    .replace(/\bxmlns(?::[A-Za-z0-9_-]+)?\s*=\s*(?:"https?:\/\/www\.w3\.org\/[^"]*"|'https?:\/\/www\.w3\.org\/[^']*')/gi, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '');
  if (/(?:https?:|wss?:)\/\//i.test(cleaned)) return true;
  if (/(?:src|href)\s*=\s*["']\/\//i.test(cleaned)) return true;
  if (/@import\s+(?:url\s*\(\s*)?["']?(?:https?:)?\/\//i.test(cleaned)) return true;
  return false;
}

/** Verify an authored HTML page defines OpenFilm's `window.film` + `frame` protocol so Studio/render will not hang 15s waiting for it. */
function checkOpenFilmHtmlProtocol(/** @type {string} */ html, /** @type {string} */ where, /** @type {string} */ path, /** @type {number} */ opIndex) {
  const withoutHtmlComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const setsFilm = /\b(?:window|globalThis|self)\s*(?:\.\s*film\b|\[\s*['"]film['"]\s*\])/.test(withoutHtmlComments);
  const hasFrame = /\bframe\b/.test(withoutHtmlComments);
  if (!setsFilm || !hasFrame) {
    throw new Wrong(`${where} 的 HTML 页面未定义 OpenFilm 协议对象 window.film.frame(t)`, {
      code: 'INVALID_PAGE_PROTOCOL',
      path,
      opIndex,
      op: 'page',
      reason: 'OpenFilm 页面必须在 <script> 中定义 window.film = { duration?, ready?, width?, height?, frame(t) { ... } }，且画面仅由时间 t（秒）决定',
    });
  }
}

function checkBox(/** @type {unknown} */ v, /** @type {string} */ where, /** @type {string} */ path = 'box', /** @type {number | undefined} */ opIndex) {
  if (v === null) return;
  const b = /** @type {any} */ (v);
  const badKeys = b && typeof b === 'object' && !Array.isArray(b)
    ? Object.keys(b).filter((k) => !['x', 'y', 'w', 'h', 'r'].includes(k))
    : [];
  if (badKeys.length) {
    const field = safeFieldName(badKeys[0]);
    throw new Wrong(`${where} 的 box 必须是 {"x":数字,"y":数字,"w":数字,"h":数字}`, {
      code: 'UNSUPPORTED_FIELD',
      path: field ? `${path}.${field}` : path,
      ...(opIndex != null ? { opIndex } : {}),
      ...(field ? { field } : {}),
      allowed: ['x', 'y', 'w', 'h', 'r'],
    });
  }
  if (!b || typeof b !== 'object' || Array.isArray(b) || !num(b.x) || !num(b.y)
    || Object.keys(b).some((k) => !num(b[k]))
    || (b.w !== undefined && !(b.w > 0))
    || (b.h !== undefined && !(b.h > 0))) {
    throw new Wrong(`${where} 的 box 必须是 {"x":数字,"y":数字,"w":数字,"h":数字}`, {
      code: 'INVALID_VALUE', path, ...(opIndex != null ? { opIndex } : {}), expected: '{"x":数字,"y":数字,"w":正数,"h":正数,"r"?:角度}',
    });
  }
}

function checkTime(/** @type {unknown} */ v, /** @type {string} */ where, /** @type {string} */ path = 'time', /** @type {number | undefined} */ opIndex) {
  if (!Array.isArray(v) || v.length < 1 || v.length > 2 || !v.every((x) => num(x) && x >= 0)) {
    throw new Wrong(`${where} 的 time 必须是 [入点, 出点]（秒，≥0）`, {
      code: 'INVALID_VALUE', path, ...(opIndex != null ? { opIndex } : {}), expected: '[入点秒, 出点秒]（非负数字）',
    });
  }
  if (v.length === 2 && !(v[1] > v[0])) {
    throw new Wrong(`${where} 的出点必须大于入点（time=${JSON.stringify(v)}）`, {
      code: 'INVALID_VALUE', path, ...(opIndex != null ? { opIndex } : {}), reason: 'time[1]（出点）必须大于 time[0]（入点）',
    });
  }
}

function checkColor(/** @type {unknown} */ v, /** @type {string} */ where, /** @type {string} */ path, /** @type {number} */ opIndex) {
  if (typeof v !== 'string') {
    throw new Wrong(`${where} 必须是合法颜色值（如 #ffffff 或 rgba(0,0,0,0.6)）`, {
      code: 'INVALID_COLOR', path, opIndex, expected: '#rgb/#rrggbb/#rrggbbaa、rgb()/rgba()、transparent 或常见颜色名',
    });
  }
  const s = v.trim();
  if (!s || s.length > 60 || !SAFE_COLOR_RE.test(s)) {
    throw new Wrong(`${where} 颜色格式不合法（仅允许十六进制、rgb/rgba、hsl/hsla 或安全颜色词）`, {
      code: 'INVALID_COLOR', path, opIndex, expected: '#rgb/#rrggbb/#rrggbbaa、rgb()/rgba()、transparent 或常见颜色名',
    });
  }
  return s;
}

/** Validate text shadow (boolean, safe preset name, or strict CSS text-shadow syntax). */
function resolveShadow(/** @type {unknown} */ v, /** @type {string} */ where, /** @type {string} */ path, /** @type {number} */ opIndex) {
  if (v === false || v === null) return 'none';
  if (v === true) return SHADOW_PRESETS.soft;
  if (typeof v !== 'string') {
    throw new Wrong(`${where} 必须是 true/false、预设名（none/soft/hard/glow/outline）或安全 text-shadow 值`, {
      code: 'INVALID_SHADOW', path, opIndex, allowed: Object.keys(SHADOW_PRESETS),
    });
  }
  const s = v.trim();
  if (!s || s.length > 120 || /[;{}<>]|url\s*\(|expression\s*\(|@import|javascript:/i.test(s)) {
    throw new Wrong(`${where} 含有不允许的阴影格式`, {
      code: 'INVALID_SHADOW', path, opIndex, allowed: Object.keys(SHADOW_PRESETS),
    });
  }
  const lower = s.toLowerCase();
  if (Object.hasOwn(SHADOW_PRESETS, lower)) return SHADOW_PRESETS[/** @type {keyof typeof SHADOW_PRESETS} */ (lower)];
  /* Split comma-separated shadow layers while keeping commas inside rgba(...) intact */
  const layers = splitCssList(s);
  if (!layers.length || layers.length > 3) {
    throw new Wrong(`${where} 阴影最多支持 3 层`, { code: 'INVALID_SHADOW', path, opIndex, allowed: Object.keys(SHADOW_PRESETS) });
  }
  for (const layer of layers) {
    /* Extract optional color function rgba(...)/hsla(...) or trailing color token */
    const tokens = splitShadowTokens(layer);
    if (tokens.length < 2 || tokens.length > 4) {
      throw new Wrong(`${where} 阴影格式不合法`, { code: 'INVALID_SHADOW', path, opIndex, allowed: Object.keys(SHADOW_PRESETS) });
    }
    let colorCount = 0;
    let lenCount = 0;
    for (const tok of tokens) {
      if (SHADOW_LEN_RE.test(tok)) lenCount++;
      else if (SAFE_COLOR_RE.test(tok)) colorCount++;
      else {
        throw new Wrong(`${where} 阴影格式不合法`, { code: 'INVALID_SHADOW', path, opIndex, allowed: Object.keys(SHADOW_PRESETS) });
      }
    }
    if (lenCount < 2 || lenCount > 3 || colorCount > 1) {
      throw new Wrong(`${where} 阴影格式不合法`, { code: 'INVALID_SHADOW', path, opIndex, allowed: Object.keys(SHADOW_PRESETS) });
    }
  }
  return s;
}

/** A clip's property value checked by name (the subset of ops.mjs setField a plan may write). */
function checkProp(/** @type {string} */ prop, /** @type {any} */ value, /** @type {string} */ where, /** @type {string} */ path, /** @type {number | undefined} */ opIndex) {
  const w = `${where}（${prop}）`;
  const fail = (/** @type {string} */ msg, /** @type {Partial<ErrorDetail>} */ extra = {}) => {
    throw new Wrong(msg, { code: 'INVALID_VALUE', path, ...(opIndex != null ? { opIndex } : {}), ...extra });
  };
  switch (prop) {
    case 'at': if (!(num(value) && value >= 0)) fail(`${w} 必须是 ≥0 的秒数`, { min: 0, expected: '≥0 的秒数' }); break;
    case 'start': if (!(value === null || (num(value) && value >= 0))) fail(`${w} 必须是 ≥0 的秒数`, { min: 0, expected: '≥0 的秒数或 null' }); break;
    case 'end': if (!(value === null || (num(value) && value > 0))) fail(`${w} 必须是 >0 的秒数`, { min: 0, expected: '>0 的秒数或 null' }); break;
    case 'speed': if (!(value === null || (num(value) && value >= SPEED_MIN && value <= SPEED_MAX))) fail(`${w} 必须在 ${SPEED_MIN}~${SPEED_MAX} 之间`, { min: SPEED_MIN, max: SPEED_MAX }); break;
    case 'volume': if (!(value === null || (num(value) && value >= 0 && value <= VOLUME_MAX))) fail(`${w} 必须在 0~${VOLUME_MAX} 之间`, { min: 0, max: VOLUME_MAX }); break;
    case 'fade': if (!(value === null || (Array.isArray(value) && value.length === 2 && value.every((x) => num(x) && x >= 0)))) fail(`${w} 必须是 [淡入秒, 淡出秒]`, { expected: '[淡入秒, 淡出秒]（非负数字）' }); break;
    case 'volumeKeys': if (!(value === null || (Array.isArray(value) && value.length <= 1000 && value.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]) && p[0] >= 0 && p[1] >= 0 && p[1] <= VOLUME_MAX && (p.length === 2 || (p.length === 3 && ['linear', 'ease-in', 'ease-out', 'ease-in-out'].includes(p[2]))))))) fail(`${w} 必须是 [[素材秒, 音量], ...]`, { expected: '[[素材秒, 音量, 可选缓动], ...]' }); break;
    case 'reverse': if (!(value === null || typeof value === 'boolean')) fail(`${w} 必须是 true/false`, { expected: 'true 或 false' }); break;
    case 'disabled': if (!(value === null || value === true || value === false)) fail(`${w} 必须是 true 或 null`, { expected: 'true 或 null' }); break;
    case 'track': if (!((Number.isInteger(value) && value >= 0) || (value && typeof value === 'object' && Object.keys(value).length === 1 && Number.isInteger(value.insert) && value.insert >= 0))) fail(`${w} 必须是轨道号或 {"insert":轨道号}`, { expected: '从 0 开始的整数轨道号或 {"insert":整数}' }); break;
    case 'box': checkBox(value, w, path, opIndex); break;
    case 'style': checkStyle(value, w, path, opIndex); break;
    case 'name': if (!(value === null || (typeof value === 'string' && value.length <= 100))) fail(`${w} 必须是不超过 100 字的文本`, { expected: '不超过 100 字的文本或 null' }); break;
    default: throw new Wrong(`${where} 不支持修改属性 "${prop}"`, {
      code: 'UNSUPPORTED_FIELD', path, ...(opIndex != null ? { opIndex } : {}), ...(safeFieldName(prop) ? { field: safeFieldName(prop) } : {}), allowed: [...PROP_NAMES],
    });
  }
}

/** One edit as ops.mjs takes it, for a prop a plan says; `disabled` false is written as removing it. */
const propEdit = (/** @type {string} */ clip, /** @type {string} */ prop, /** @type {any} */ value) =>
  ({ clip, prop, value: prop === 'disabled' && value === false ? null : prop === 'reverse' && value === false ? null : value });

/* ── CSS animation style helpers (mirrors OpenFilm clip-motion.mjs & clip-presets.ts) ── */

function splitCssList(/** @type {string} */ text) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function splitShadowTokens(/** @type {string} */ text) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of text.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function parseDecls(/** @type {string} */ style) {
  /** @type {[string, string][]} */
  const out = [];
  let depth = 0, cur = '';
  const push = () => {
    const idx = cur.indexOf(':');
    if (idx > 0) {
      const k = cur.slice(0, idx).trim().toLowerCase();
      const v = cur.slice(idx + 1).trim();
      if (k && v) out.push([k, v]);
    }
    cur = '';
  };
  for (const ch of style || '') {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ';' && depth === 0) push();
    else cur += ch;
  }
  if (cur.trim()) push();
  return out;
}

function animationsOf(/** @type {string | undefined} */ style) {
  const found = parseDecls(style ?? '').filter(([p]) => p === 'animation').pop();
  return found ? splitCssList(found[1]) : [];
}

function withAnimations(/** @type {string | undefined} */ style, /** @type {string[]} */ entries) {
  const parts = parseDecls(style ?? '').filter(([p]) => p !== 'animation').map(([p, v]) => `${p}: ${v}`);
  if (entries.length) parts.push(`animation: ${entries.join(', ')}`);
  return parts.join('; ');
}

function withPresetAnim(/** @type {string | undefined} */ style, /** @type {'in' | 'out'} */ slot, /** @type {{ name: string, ease: string }} */ preset, /** @type {number} */ secs) {
  const kept = animationsOf(style).filter((e) => !e.split(/\s+/)[0].startsWith(`motion-${slot}-`));
  const s = `${round(secs)}s`;
  const entry = slot === 'in'
    ? `${preset.name} ${s} ${preset.ease} backwards`
    : `${preset.name} ${s} ${preset.ease} calc(var(--clip-length) - ${s}) forwards`;
  const own = kept.findIndex((e) => /--(translate|scale|rotate|opacity)$/.test(e.split(/\s+/)[0]));
  kept.splice(own < 0 ? kept.length : own, 0, entry);
  return withAnimations(style, kept);
}

function withCutMoveAnim(/** @type {string | undefined} */ style, /** @type {'in' | 'out'} */ edge, /** @type {{ name: string, ease: string } | null} */ move, /** @type {number} */ secs) {
  const kept = animationsOf(style).filter((e) => !e.trim().startsWith(`motion-cut-${edge}-`));
  if (!move) return withAnimations(style, kept);
  const s = `${round(secs)}s`;
  const entry = edge === 'in'
    ? `${move.name} ${s} ${move.ease} backwards`
    : `${move.name} ${s} ${move.ease} calc(var(--clip-length) - ${s}) forwards`;
  const own = kept.findIndex((e) => /--(translate|scale|rotate|opacity)$/.test(e.split(/\s+/)[0]));
  kept.splice(own < 0 ? kept.length : own, 0, entry);
  return withAnimations(style, kept);
}

function headStyle(/** @type {string | undefined} */ style) {
  return withAnimations(style, animationsOf(style).filter((e) => !/^motion-(cut-)?out-/.test(e.trim().split(/\s+/)[0] ?? '')));
}

function restStyle(/** @type {string | undefined} */ style) {
  return withAnimations(style, animationsOf(style).filter((e) => !/^motion-(cut-)?in-/.test(e.trim().split(/\s+/)[0] ?? '')));
}

/* ── Geometry helpers: fit ("cover" | "contain") and text box layout ── */

/**
 * Compute centered `box` for `fit: "cover" | "contain"` against the current stage.
 * @param {{ w: number, h: number }} stage @param {number} assetW @param {number} assetH @param {'cover' | 'contain'} mode
 */
function computeFitBox(stage, assetW, assetH, mode) {
  const scale = mode === 'cover'
    ? Math.max(stage.w / assetW, stage.h / assetH)
    : Math.min(stage.w / assetW, stage.h / assetH);
  const w = mode === 'cover'
    ? Math.max(stage.w, Math.ceil(assetW * scale - 1e-9))
    : Math.max(1, Math.round(assetW * scale));
  const h = mode === 'cover'
    ? Math.max(stage.h, Math.ceil(assetH * scale - 1e-9))
    : Math.max(1, Math.round(assetH * scale));
  const x = roundHalf((stage.w - w) / 2);
  const y = roundHalf((stage.h - h) / 2);
  return { x, y, w, h };
}

/**
 * Compute safe default `box` and default alignment for `op: "text"` given a preset `position`, `stage`, and `fontSize`.
 * @param {string} position @param {{ w: number, h: number }} stage @param {number} fontSize @param {number} lines
 */
function computeTextBox(position, stage, fontSize, lines) {
  const sw = stage.w;
  const sh = stage.h;
  const padX = Math.round(sw * 0.06);
  const padY = Math.round(sh * 0.08);
  const isCorner = position.includes('-left') || position.includes('-right');
  const w = Math.max(120, Math.min(sw - padX * 2, Math.round(sw * (isCorner ? 0.56 : 0.88))));
  const rawH = Math.round(fontSize * 1.45 * Math.max(1, lines) + fontSize * 0.55);
  const h = Math.max(64, Math.min(Math.round(sh * 0.65), rawH));
  let x = Math.round((sw - w) / 2);
  let y = Math.round((sh - h) / 2);
  if (position === 'top') y = padY;
  else if (position === 'bottom') y = sh - padY - h;
  else if (position === 'lower-third') y = Math.round(sh * 0.78 - h / 2);
  else if (position === 'top-left') { x = padX; y = padY; }
  else if (position === 'top-right') { x = sw - padX - w; y = padY; }
  else if (position === 'bottom-left') { x = padX; y = sh - padY - h; }
  else if (position === 'bottom-right') { x = sw - padX - w; y = sh - padY - h; }
  x = Math.max(0, Math.min(sw - w, x));
  y = Math.max(0, Math.min(sh - h, y));
  return { x, y, w, h };
}

/**
 * Check a plan and make it into ops; try them on a copy of the film.
 * @param {any} plan @param {Env} env
 * @returns {{ ok: true, batches: any[][], ops: any[], after: any, before: any, stale: boolean, warnings: string[], stats: Stats } | { ok: false, errors: string[], errorDetails: ErrorDetail[], warnings: string[] }}
 * @typedef {{ inserted: string[], removed: string[], changed: string[], tracksBefore: number, tracksAfter: number, duration: number }} Stats
 */
export function compilePlan(plan, env) {
  /** @type {string[]} */
  const warnings = [];
  /** @type {string[]} */
  const warningCodes = [];
  const warn = (/** @type {string} */ msg, /** @type {string} */ code) => {
    warnings.push(msg);
    if (code && !warningCodes.includes(code)) warningCodes.push(code);
  };
  const before = env.film ? clone(env.film) : empty();
  try {
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.ops)) {
      throw new Wrong('方案中没有 ops 操作列表', { code: 'INVALID_PLAN', path: 'ops', expected: '非空操作数组' });
    }
    if (!plan.ops.length) {
      throw new Wrong('方案的 ops 是空的，没有要执行的操作', { code: 'INVALID_PLAN', path: 'ops', expected: '至少包含 1 条操作' });
    }
    if (plan.ops.length > MAX_OPS) {
      throw new Wrong(`方案的操作超过 ${MAX_OPS} 条`, { code: 'INVALID_PLAN', path: 'ops', max: MAX_OPS });
    }
    if (plan.project == null || plan.project === '') {
      throw new Wrong('方案缺少 project（工程标识）。请让 AI 原样抄写快照中的 project 字段', { code: 'MISSING_FIELD', path: 'project', field: 'project' });
    }
    if (String(plan.project) !== env.projectId) {
      throw new Wrong(`方案属于另一个工程（${String(plan.project)}），不是当前打开的工程。请在正确的工程中应用，或重新复制工程给 AI`, {
        code: 'PROJECT_MISMATCH', path: 'project', field: 'project',
      });
    }
    const stale = plan.rev == null || String(plan.rev) !== String(env.rev ?? '');
    if (plan.rev == null) warn('方案没有写 rev（工程版本），无法确认它基于当前时间线。', 'MISSING_REV');

    const used = clipIds(before);
    /** Working asset map shared across segments so `op: "page"` creations/deletions carry into subsequent segments and `checkResult`. */
    /** @type {Map<string, Asset & { alias?: string }>} */
    const workingByPath = new Map((env.assets ?? []).map((a) => [a.path, { ...a }]));
    /** @type {Map<string, { path: string, content: string | null, kind: 'page' | 'code' }>} */
    const pageWriteMap = new Map();
    /* A `clear` is a step of its own; also flush a batch boundary before `transition`/`text` if earlier ops in
       the current run removed/moved clips (which may drop empty tracks at batch end and shift track indices). */
    /** @type {[any, number][][]} */
    const segments = [];
    /** @type {[any, number][]} */
    let run = [];
    let runHasRemoval = false;
    plan.ops.forEach((/** @type {any} */ o, /** @type {number} */ i) => {
      if (o?.op === 'clear') {
        if (run.length) segments.push(run);
        segments.push([[o, i]]);
        run = [];
        runHasRemoval = false;
      } else {
        if (runHasRemoval && (o?.op === 'transition' || o?.op === 'text')) {
          segments.push(run);
          run = [];
          runHasRemoval = false;
        }
        run.push([o, i]);
        if (o?.op === 'remove' || o?.op === 'delete' || o?.op === 'move') runHasRemoval = true;
      }
    });
    if (run.length) segments.push(run);
    let after = before;
    /** @type {any[][]} */
    const batches = [];
    for (const seg of segments) {
      const ops = makeOps(seg, after, env, warn, used, workingByPath, pageWriteMap);
      if (!ops.length) continue;
      after = simulate(after, ops, env.applyOps);
      batches.push(ops);
    }
    const pageWrites = [...pageWriteMap.values()];
    if (!batches.length && !pageWrites.length) {
      throw new Wrong('方案展开后没有任何要执行的操作', { code: 'INVALID_PLAN', path: 'ops' });
    }
    const effectiveEnv = { ...env, assets: [...workingByPath.values()] };
    const { errors, errorDetails } = checkResult(before, after, effectiveEnv);
    if (errors.length) return { ok: false, errors, errorDetails, warnings, warningCodes };
    const stats = statsOf(before, after, effectiveEnv, pageWrites);
    return { ok: true, batches, ops: batches.flat(), pageWrites, after, before, stale, warnings, warningCodes, stats };
  } catch (e) {
    if (e instanceof Wrong) {
      return {
        ok: false,
        errors: [e.message],
        errorDetails: e.detail ? [e.detail] : [],
        warnings,
        warningCodes,
      };
    }
    throw e;
  }
}

/** A run of the plan's operations as ops.mjs takes them, each checked; asset ids resolved, splits, transitions, text and clears worked out. */
function makeOps(
  /** @type {[any, number][]} */ planOps,
  /** @type {any} */ before,
  /** @type {Env} */ env,
  /** @type {(msg: string, code: string) => void} */ warn,
  /** @type {Set<string>} */ used,
  /** @type {Map<string, Asset & { alias?: string }>} */ workingByPath,
  /** @type {Map<string, { path: string, content: string | null, kind: 'page' | 'code' }>} */ pageWriteMap,
) {
  const byKey = new Map();
  const byName = new Map();
  const durByPath = new Map();
  const rebuildLookup = () => {
    byKey.clear();
    byName.clear();
    durByPath.clear();
    for (const a of workingByPath.values()) {
      byKey.set(a.id, a);
      byKey.set(a.path, a);
      if (a.alias) byKey.set(a.alias, a);
      if (num(a.dur)) durByPath.set(a.path, a.dur);
      const name = a.path.split('/').pop();
      if (name) byName.set(name, byName.has(name) ? null : a);
    }
  };
  rebuildLookup();
  /** When an overlap transition splits incoming clip `id` into head (`id`) and rest (`restId`), remember `id -> restId` for chained transitions. */
  const tailAlias = new Map();

  /** what a src names: an asset of the project, by id or path (a unique file name too, as chat models often write it) */
  const srcOf = (/** @type {unknown} */ src, /** @type {string} */ where, /** @type {string} */ path, /** @type {number} */ opIndex) => {
    if (typeof src !== 'string' || !src) {
      throw new Wrong(`${where} 缺少 src（素材）`, { code: 'MISSING_FIELD', path, opIndex, op: 'insert', field: 'src' });
    }
    const norm = normalizeFilmSrc(src);
    const a = byKey.get(src) ?? byKey.get(norm) ?? byKey.get(norm.replace(/^\.?\//, '')) ?? byKey.get(norm.replace(/^@/, ''))
      ?? (!norm.includes('/') ? byName.get(norm) : null);
    if (!a) {
      throw new Wrong(`${where} 引用的素材 "${src}" 不在当前工程中。请只使用快照 assets 里的 id、path 或文件名`, {
        code: 'UNKNOWN_ASSET', path, opIndex, op: 'insert', field: 'src',
      });
    }
    if (!fileKind(a.path)) {
      throw new Wrong(`${where} 的素材 "${a.path}" 不是 OpenFilm 能放上时间线的文件`, {
        code: 'INVALID_VALUE', path, opIndex, op: 'insert', field: 'src', reason: '素材类型不能放上时间线',
      });
    }
    return a;
  };
  /** @type {any[]} */
  const ops = [];
  /** the film as the ops so far leave it (for split, fit, transition, text which need current stage/clips) */
  const now = () => (ops.length ? simulate(before, ops, env.applyOps) : before);
  const lockedTracks = () => (now().tracks ?? []).map((/** @type {any} */ t) => Boolean(t.locked));
  const clipRef = (/** @type {unknown} */ id, /** @type {string} */ where, /** @type {string} */ path, /** @type {number} */ opIndex, /** @type {string} */ opName) => {
    if (typeof id !== 'string' || !id) {
      throw new Wrong(`${where} 缺少 clip（片段 id）`, { code: 'MISSING_FIELD', path, opIndex, op: opName, field: 'clip' });
    }
    return id;
  };
  const trackTarget = (/** @type {any} */ o, /** @type {any} */ out, /** @type {string} */ where, /** @type {string} */ basePath, /** @type {number} */ opIndex, /** @type {string} */ opName) => {
    const named = ['track', 'newTrack', 'after'].filter((k) => o[k] != null);
    if (named.length > 1) {
      throw new Wrong(`${where} 的 track / newTrack / after 只能写一个`, {
        code: 'CONFLICTING_FIELDS', path: `${basePath}.${named[1]}`, opIndex, op: opName, field: named[1],
        reason: 'track、newTrack、after 只能三选一',
      });
    }
    if (o.track != null) {
      if (!Number.isInteger(o.track) || o.track < 0) {
        throw new Wrong(`${where} 的 track 必须是 ≥0 的整数`, {
          code: 'INVALID_VALUE', path: `${basePath}.track`, opIndex, op: opName, field: 'track', min: 0, expected: '从 0 开始的整数轨道号',
        });
      }
      out.track = o.track;
    }
    if (o.newTrack != null) {
      if (!Number.isInteger(o.newTrack) || o.newTrack < 0) {
        throw new Wrong(`${where} 的 newTrack 必须是 ≥0 的整数`, {
          code: 'INVALID_VALUE', path: `${basePath}.newTrack`, opIndex, op: opName, field: 'newTrack', min: 0, expected: '从 0 开始的整数轨道号',
        });
      }
      out.newTrack = o.newTrack;
    }
    if (o.after != null) out.after = clipRef(o.after, where, `${basePath}.after`, opIndex, opName);
  };
  /* chat models often write track:0 on the first insert of an empty film (or track:N for a new one at the end):
     a track index that is exactly the track count is taken as that new track, instead of failing with "no track" */
  const trackOrNew = (/** @type {any} */ out, /** @type {string} */ where) => {
    if (out.track == null || out.newTrack != null) return;
    const count = (now().tracks ?? []).length;
    if (out.track === count) {
      delete out.track;
      out.newTrack = count;
      warn(`${where} 的 track ${count} 原本不存在，已作为新轨道创建。`, 'TRACK_CREATED_IMPLICITLY');
    }
  };
  const trackFree = (/** @type {any} */ track, /** @type {number} */ startSec, /** @type {number} */ endSec, /** @type {Set<string>} */ skip = new Set()) => {
    if (!track || track.locked || track.hidden || track.muted || track.captions) return false;
    for (const c of track.clips ?? []) {
      if (skip.has(c.id)) continue;
      const at = Number(c.at ?? 0);
      const len = clipLength(c, durByPath.get(c.src));
      const end = len != null ? at + len : Infinity;
      if (at < endSec - 0.001 && end > startSec + 0.001) return false;
    }
    return true;
  };

  planOps.forEach(([raw, i]) => {
    const basePath = `ops[${i}]`;
    const where = `第 ${i + 1} 条操作（${raw?.op ?? '?'}）`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.op !== 'string') {
      throw new Wrong(`第 ${i + 1} 条操作格式错误：每条操作必须是带 "op" 的对象`, {
        code: 'INVALID_VALUE', path: basePath, opIndex: i, expected: '带 "op" 字符串字段的对象',
      });
    }
    const o = { ...raw };
    switch (o.op) {
      case 'insert': {
        /* a clip's fields written beside op (a slip models make) are read as its clip's */
        if (!o.clip && !o.from && o.src != null) {
          o.clip = {};
          for (const k of CLIP_FIELDS) if (k in o && k !== 'id') { o.clip[k] = o[k]; delete o[k]; }
          if ('id' in o) { o.clip.id = o.id; delete o.id; }
        }
        onlyKeys(o, INSERT_OUTER_FIELDS, where, { basePath, opIndex: i, op: 'insert', clipOuterCheck: true });
        if (o.at != null && !(num(o.at) && o.at >= 0)) {
          throw new Wrong(`${where} 的 at 必须是 ≥0 的秒数`, {
            code: 'INVALID_VALUE', path: `${basePath}.at`, opIndex: i, op: 'insert', field: 'at', min: 0,
          });
        }
        if (o.at == null && o.after == null && o.from == null) warn(`${where} 没有写 at，片段会放在 0 秒处。`, 'MISSING_AT_DEFAULT_ZERO');
        /** @type {any} */
        const out = { op: 'insert' };
        let id, fade, volumeKeys, src;
        if (o.from != null) {
          if (o.clip) {
            throw new Wrong(`${where} 的 clip 与 from 只能写一个`, {
              code: 'CONFLICTING_FIELDS', path: `${basePath}.from`, opIndex: i, op: 'insert', field: 'from', reason: 'clip 与 from 只能写一个',
            });
          }
          const from = clipRef(o.from, where, `${basePath}.from`, i, 'insert');
          const found = findClip(now(), from);
          if (!found) {
            throw new Wrong(`${where} 要复制的片段 "${from}" 不存在`, {
              code: 'UNKNOWN_CLIP', path: `${basePath}.from`, opIndex: i, op: 'insert', field: 'from', ...(safeClipName(from) ? { clip: from } : {}),
            });
          }
          /* a copy of the clip as the film has it, every field (as ops.mjs's `from` makes one), alone: no link to the original */
          const copy = clone(found.clip);
          delete copy.id;
          if (copy.attrs) { delete copy.attrs['data-link']; if (!Object.keys(copy.attrs).length) delete copy.attrs; }
          src = copy.src;
          out.clip = copy;
        } else {
          const c = o.clip;
          if (!c || typeof c !== 'object' || Array.isArray(c)) {
            throw new Wrong(`${where} 缺少 clip`, { code: 'MISSING_FIELD', path: `${basePath}.clip`, opIndex: i, op: 'insert', field: 'clip' });
          }
          onlyKeys(c, CLIP_FIELDS, `${where} 的 clip`, { basePath: `${basePath}.clip`, opIndex: i, op: 'insert', clipInnerCheck: true });
          const asset = srcOf(c.src, where, `${basePath}.clip.src`, i);
          src = normalizeFilmSrc(asset.path);
          /** @type {any} */
          const clip = { src: normalizeFilmSrc(asset.path) };
          let time = c.time;
          if (time == null && (c.in != null || c.out != null)) time = c.out != null ? [c.in ?? 0, c.out] : [c.in];
          if (time != null) { checkTime(time, where, `${basePath}.clip.time`, i); clip.time = time.map(round); }
          const kind = c.sound === true ? 'sound' : fileKind(asset.path);
          if (kind === 'still' && !(Array.isArray(clip.time) && clip.time.length === 2)) {
            throw new Wrong(`${where} 插入图片必须写 time:[0, 显示秒数]`, {
              code: 'MISSING_FIELD', path: `${basePath}.clip.time`, opIndex: i, op: 'insert', field: 'time', reason: '图片素材必须指定 time:[0, 显示秒数]',
            });
          }
          if (kind === 'page' && !num(asset.dur) && !(Array.isArray(clip.time) && clip.time.length === 2)) {
            throw new Wrong(`${where} 插入无固定 duration 的 HTML 页面片段必须写 time:[0, 显示秒数]`, {
              code: 'MISSING_FIELD', path: `${basePath}.clip.time`, opIndex: i, op: 'insert', field: 'time', reason: '无固定 duration 的 HTML 页面片段必须指定 time:[0, 显示秒数]',
            });
          }
          if (c.sound != null) {
            if (c.sound !== true || fileKind(asset.path) !== 'video') {
              throw new Wrong(`${where} 的 sound:true 只能用于视频素材（取其声音）`, {
                code: 'INVALID_VALUE', path: `${basePath}.clip.sound`, opIndex: i, op: 'insert', field: 'sound', reason: 'sound:true 仅用于提取视频素材的原声',
              });
            }
            clip.sound = true;
          }
          if (c.speed != null) { checkProp('speed', c.speed, where, `${basePath}.clip.speed`, i); if (kind !== 'still') clip.speed = c.speed; }
          if (c.volume != null) {
            checkProp('volume', c.volume, where, `${basePath}.clip.volume`, i);
            if (kind === 'video' || kind === 'sound') clip.volume = c.volume;
            else warn(`${where} 是${kind === 'page' ? '页面' : '图片'}片段（无音轨），已自动忽略 volume。`, 'VOLUME_IGNORED_ON_SILENT_KIND');
          }
          if (c.size != null) {
            if (kind !== 'page') {
              throw new Wrong(`${where} 的 size 仅适用于 HTML 页面片段`, {
                code: 'INVALID_VALUE', path: `${basePath}.clip.size`, opIndex: i, op: 'insert', field: 'size', reason: 'size 仅适用于 HTML 页面（page）片段',
              });
            }
            checkPageSize(c.size, where, `${basePath}.clip.size`, i);
            clip.size = { w: c.size.w, h: c.size.h };
          }
          if (c.box != null && c.fit != null) {
            throw new Wrong(`${where} 的 box 与 fit 不能同时指定`, {
              code: 'CONFLICTING_FIELDS', path: `${basePath}.clip.fit`, opIndex: i, op: 'insert', field: 'fit', reason: 'fit 与 box 互斥，只能写其中一个',
            });
          }
          if (c.fit != null) {
            if (typeof c.fit !== 'string' || !FIT_MODES.includes(/** @type {any} */ (c.fit))) {
              throw new Wrong(`${where} 的 fit 仅支持 cover 或 contain`, {
                code: 'INVALID_VALUE', path: `${basePath}.clip.fit`, opIndex: i, op: 'insert', field: 'fit', allowed: [...FIT_MODES],
              });
            }
            if (kind === 'sound') {
              warn(`${where} 是音频片段，已忽略 fit="${c.fit}"。`, 'FIT_IGNORED_ON_AUDIO');
            } else if (num(asset.w) && asset.w > 0 && num(asset.h) && asset.h > 0) {
              const stage = now().stage ?? { w: 1920, h: 1080 };
              clip.box = computeFitBox(stage, asset.w, asset.h, /** @type {'cover' | 'contain'} */ (c.fit));
            } else {
              warn(`${where} 的素材缺少宽高信息，已跳过 fit="${c.fit}" 计算。`, 'FIT_SKIPPED_NO_DIMENSIONS');
            }
          }
          if (c.box != null) { checkBox(c.box, where, `${basePath}.clip.box`, i); clip.box = c.box; }
          if (c.style != null) { checkStyle(c.style, where, `${basePath}.clip.style`, i); clip.style = c.style; }
          if (c.reverse != null) {
            if (c.reverse !== true && c.reverse !== false) {
              throw new Wrong(`${where} 的 reverse 必须是 true/false`, {
                code: 'INVALID_VALUE', path: `${basePath}.clip.reverse`, opIndex: i, op: 'insert', field: 'reverse', expected: 'true 或 false',
              });
            }
            if (c.reverse && kind !== 'video') {
              throw new Wrong(`${where} 的 reverse 仅支持视频片段`, {
                code: 'INVALID_VALUE', path: `${basePath}.clip.reverse`, opIndex: i, op: 'insert', field: 'reverse', reason: 'reverse 仅支持视频片段',
              });
            }
            if (c.reverse) clip.reverse = true;
          }
          if (c.name != null) { checkProp('name', c.name, where, `${basePath}.clip.name`, i); clip.attrs = { 'data-name': String(c.name) }; }
          if (c.fade != null) { checkProp('fade', c.fade, where, `${basePath}.clip.fade`, i); fade = c.fade; }
          if (c.volumeKeys != null) { checkProp('volumeKeys', c.volumeKeys, where, `${basePath}.clip.volumeKeys`, i); volumeKeys = c.volumeKeys; }
          if (c.id != null) {
            if (!isClipId(c.id)) {
              throw new Wrong(`${where} 的 id "${String(c.id)}" 不合法：须以英文字母开头，只含字母、数字、- 和 _`, {
                code: 'INVALID_VALUE', path: `${basePath}.clip.id`, opIndex: i, op: 'insert', field: 'id',
                reason: 'clip.id 须以英文字母开头，最多 64 个字母、数字、下划线或短横线',
              });
            }
            if (used.has(c.id)) {
              throw new Wrong(`${where} 的 id "${c.id}" 已被其他片段使用`, {
                code: 'DUPLICATE_ID', path: `${basePath}.clip.id`, opIndex: i, op: 'insert', field: 'id', clip: c.id,
              });
            }
            id = c.id;
          }
          out.clip = clip;
        }
        id ??= newClipId(src ?? 'clip', used);
        used.add(id);
        out.clip.id = id;
        if (o.at != null) out.at = round(o.at);
        trackTarget(o, out, where, basePath, i, 'insert');
        trackOrNew(out, where);
        if (out.after != null && !findClip(now(), out.after)) {
          throw new Wrong(`${where} 的 after 片段 "${out.after}" 不存在`, {
            code: 'UNKNOWN_CLIP', path: `${basePath}.after`, opIndex: i, op: 'insert', field: 'after', ...(safeClipName(out.after) ? { clip: out.after } : {}),
          });
        }
        ops.push(out);
        const postEdits = [];
        if (fade) postEdits.push(propEdit(id, 'fade', fade));
        if (volumeKeys) postEdits.push(propEdit(id, 'volumeKeys', volumeKeys));
        if (postEdits.length) ops.push({ op: 'props', edits: postEdits });
        break;
      }
      case 'move': {
        onlyKeys(o, ['op', 'clip', 'at', 'track', 'newTrack'], where, { basePath, opIndex: i, op: 'move' });
        if (!(num(o.at) && o.at >= 0)) {
          throw new Wrong(`${where} 必须写 at（≥0 的秒数）`, {
            code: 'INVALID_VALUE', path: `${basePath}.at`, opIndex: i, op: 'move', field: 'at', min: 0,
          });
        }
        /** @type {any} */
        const out = { op: 'move', clip: clipRef(o.clip, where, `${basePath}.clip`, i, 'move'), at: round(o.at) };
        trackTarget(o, out, where, basePath, i, 'move');
        if (out.after) throw new Wrong(`${where} 不支持 after`, { code: 'UNSUPPORTED_FIELD', path: `${basePath}.after`, opIndex: i, op: 'move', field: 'after' });
        trackOrNew(out, where);
        ops.push(out);
        break;
      }
      case 'remove': case 'delete': {
        onlyKeys(o, ['op', 'clip'], where, { basePath, opIndex: i, op: 'remove' });
        const ids = Array.isArray(o.clip) ? o.clip : [o.clip];
        for (const id of ids) { ops.push({ op: 'remove', clip: clipRef(id, where, `${basePath}.clip`, i, 'remove') }); used.delete(id); }
        break;
      }
      case 'split': {
        onlyKeys(o, ['op', 'clip', 'at', 'restId'], where, { basePath, opIndex: i, op: 'split' });
        const id = clipRef(o.clip, where, `${basePath}.clip`, i, 'split');
        if (!num(o.at)) {
          throw new Wrong(`${where} 必须写 at（成片上的分割时间，秒）`, {
            code: 'INVALID_VALUE', path: `${basePath}.at`, opIndex: i, op: 'split', field: 'at', expected: '成片上的分割秒数',
          });
        }
        if (o.restId != null) {
          if (!isClipId(o.restId)) {
            throw new Wrong(`${where} 的 restId 不合法`, {
              code: 'INVALID_VALUE', path: `${basePath}.restId`, opIndex: i, op: 'split', field: 'restId',
              reason: 'restId 须以英文字母开头，最多 64 个字母、数字、下划线或短横线',
            });
          }
          if (used.has(o.restId)) {
            throw new Wrong(`${where} 的 restId "${o.restId}" 已被使用`, {
              code: 'DUPLICATE_ID', path: `${basePath}.restId`, opIndex: i, op: 'split', field: 'restId', clip: o.restId,
            });
          }
        }
        const film = now();
        const where0 = findClip(film, id);
        if (!where0) {
          throw new Wrong(`${where} 的片段 "${id}" 不存在`, {
            code: 'UNKNOWN_CLIP', path: `${basePath}.clip`, opIndex: i, op: 'split', field: 'clip', ...(safeClipName(id) ? { clip: id } : {}),
          });
        }
        const c = where0.clip;
        if (c.reverse) {
          throw new Wrong(`${where} 暂不支持分割倒放片段`, {
            code: 'INVALID_VALUE', path: `${basePath}.clip`, opIndex: i, op: 'split', field: 'clip', reason: '暂不支持分割倒放片段',
          });
        }
        const asset = env.assets.find((a) => a.path === c.src);
        const kind = clipKind(c);
        const at0 = Number(c.at ?? 0);
        const len = clipLength(c, asset?.dur);
        if (len == null) {
          throw new Wrong(`${where} 无法得知片段 "${id}" 的时长，不能分割（请先设置出点）`, {
            code: 'INVALID_VALUE', path: `${basePath}.clip`, opIndex: i, op: 'split', field: 'clip', reason: '无法得知片段时长，请先设置出点',
          });
        }
        const cut = round(o.at);
        if (!(cut > at0 + 0.001 && cut < at0 + len - 0.001)) {
          throw new Wrong(`${where} 的分割点 ${cut}s 不在片段 "${id}" 的范围内（${at0}s ~ ${round(at0 + len)}s）`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.at`, opIndex: i, op: 'split', field: 'at',
            ...(safeClipName(id) ? { clip: id } : {}), min: at0, max: round(at0 + len),
          });
        }
        const time = Array.isArray(c.time) ? c.time : [0];
        const speed = kind === 'still' ? 1 : (num(c.speed) ? c.speed : 1);
        const start = Number(time[0] ?? 0);
        const end = time.length === 2 ? Number(time[1]) : round(start + len * speed);
        const mid = round(start + (cut - at0) * speed);
        const restId = o.restId ?? newClipId(c.src, used);
        used.add(restId);
        const restTime = kind === 'still' ? [0, round(end - mid)] : [mid, end];
        ops.push({ op: 'split', clip: id, at: cut, time: kind === 'still' ? [0, round(mid - start)] : [start, mid], restTime, restId });
        break;
      }
      case 'props': {
        onlyKeys(o, ['op', 'edits'], where, { basePath, opIndex: i, op: 'props' });
        if (!Array.isArray(o.edits) || !o.edits.length) {
          throw new Wrong(`${where} 需要 edits 列表`, {
            code: 'MISSING_FIELD', path: `${basePath}.edits`, opIndex: i, op: 'props', field: 'edits', expected: '非空属性修改数组',
          });
        }
        const edits = o.edits.map((/** @type {any} */ e, /** @type {number} */ k) => {
          const ep = `${basePath}.edits[${k}]`;
          const w = `${where} 第 ${k + 1} 项`;
          if (!e || typeof e !== 'object' || Array.isArray(e)) {
            throw new Wrong(`${w} 格式错误`, { code: 'INVALID_VALUE', path: ep, opIndex: i, op: 'props', expected: '{"clip","prop","value"}' });
          }
          onlyKeys(e, ['clip', 'prop', 'value'], w, { basePath: ep, opIndex: i, op: 'props' });
          if (!PROP_NAMES.has(e.prop)) {
            throw new Wrong(`${w} 不支持属性 "${String(e.prop)}"`, {
              code: 'UNSUPPORTED_FIELD', path: `${ep}.prop`, opIndex: i, op: 'props',
              ...(safeFieldName(e.prop) ? { field: safeFieldName(e.prop) } : {}), allowed: [...PROP_NAMES],
            });
          }
          checkProp(e.prop, e.value ?? null, w, `${ep}.value`, i);
          return propEdit(clipRef(e.clip, w, `${ep}.clip`, i, 'props'), e.prop, e.value ?? null);
        });
        ops.push({ op: 'props', edits });
        break;
      }
      case 'set': {
        onlyKeys(o, ['op', 'clip', 'field', 'value'], where, { basePath, opIndex: i, op: 'set' });
        if (!SET_FIELDS.has(o.field)) {
          throw new Wrong(`${where} 不支持设置 "${String(o.field)}"`, {
            code: 'UNSUPPORTED_FIELD', path: `${basePath}.field`, opIndex: i, op: 'set',
            ...(safeFieldName(o.field) ? { field: safeFieldName(o.field) } : {}), allowed: [...SET_FIELDS],
          });
        }
        if (o.field === 'time') {
          checkTime(o.value, where, `${basePath}.value`, i);
          ops.push({ op: 'set', clip: clipRef(o.clip, where, `${basePath}.clip`, i, 'set'), field: 'time', value: o.value.map(round) });
          break;
        }
        checkProp(o.field, o.value ?? null, where, `${basePath}.value`, i);
        ops.push({ op: 'props', edits: [propEdit(clipRef(o.clip, where, `${basePath}.clip`, i, 'set'), o.field, o.value ?? null)] });
        break;
      }
      case 'track': {
        onlyKeys(o, ['op', 'track', 'field', 'value'], where, { basePath, opIndex: i, op: 'track' });
        if (!TRACK_FIELDS.has(o.field)) {
          throw new Wrong(`${where} 只能设置 hidden 或 muted（锁定轨道请用户自己操作）`, {
            code: 'UNSUPPORTED_FIELD', path: `${basePath}.field`, opIndex: i, op: 'track',
            ...(safeFieldName(o.field) ? { field: safeFieldName(o.field) } : {}), allowed: [...TRACK_FIELDS],
          });
        }
        if (!Number.isInteger(o.track) || o.track < 0) {
          throw new Wrong(`${where} 的 track 必须是轨道号`, {
            code: 'INVALID_VALUE', path: `${basePath}.track`, opIndex: i, op: 'track', field: 'track', min: 0,
          });
        }
        if (typeof o.value !== 'boolean') {
          throw new Wrong(`${where} 的 value 必须是 true/false`, {
            code: 'INVALID_VALUE', path: `${basePath}.value`, opIndex: i, op: 'track', field: 'value', expected: 'true 或 false',
          });
        }
        if (lockedTracks()[o.track]) {
          throw new Wrong(`${where} 的轨道 ${o.track} 已锁定，不能修改`, {
            code: 'LOCKED_TRACK', path: `${basePath}.track`, opIndex: i, op: 'track', field: 'track',
          });
        }
        ops.push({ op: 'track', track: o.track, field: o.field, value: o.value });
        break;
      }
      case 'stage': {
        onlyKeys(o, ['op', 'w', 'h'], where, { basePath, opIndex: i, op: 'stage' });
        if (!(Number.isInteger(o.w) && Number.isInteger(o.h) && o.w >= 16 && o.h >= 16 && o.w <= 8192 && o.h <= 8192)) {
          throw new Wrong(`${where} 的 w/h 必须是 16~8192 的整数像素`, {
            code: 'INVALID_VALUE', path: `${basePath}.${!(Number.isInteger(o.w) && o.w >= 16 && o.w <= 8192) ? 'w' : 'h'}`,
            opIndex: i, op: 'stage', min: 16, max: 8192, expected: '16~8192 的整数像素',
          });
        }
        ops.push({ op: 'stage', w: o.w, h: o.h });
        break;
      }
      case 'reorder': {
        onlyKeys(o, ['op', 'from', 'to'], where, { basePath, opIndex: i, op: 'reorder' });
        if (!Number.isInteger(o.from) || !Number.isInteger(o.to) || o.from < 0 || o.to < 0) {
          throw new Wrong(`${where} 的 from/to 必须是轨道号`, {
            code: 'INVALID_VALUE', path: `${basePath}.${!Number.isInteger(o.from) || o.from < 0 ? 'from' : 'to'}`,
            opIndex: i, op: 'reorder', min: 0,
          });
        }
        ops.push({ op: 'reorder', from: o.from, to: o.to });
        break;
      }
      case 'clear': {
        onlyKeys(o, ['op'], where, { basePath, opIndex: i, op: 'clear' });
        const film = now();
        let n = 0;
        for (const t of film.tracks ?? []) if (!t.locked) for (const c of t.clips ?? []) { ops.push({ op: 'remove', clip: c.id }); used.delete(c.id); n++; }
        tailAlias.clear();
        if (!n) warn(`${where}：时间线上没有可清空的片段。`, 'CLEAR_EMPTY_TIMELINE');
        break;
      }
      case 'transition': {
        onlyKeys(o, TRANSITION_FIELDS, where, { basePath, opIndex: i, op: 'transition' });
        const rawFrom = clipRef(o.from, where, `${basePath}.from`, i, 'transition');
        const rawTo = clipRef(o.to, where, `${basePath}.to`, i, 'transition');
        if (rawFrom === rawTo) {
          throw new Wrong(`${where} 的 from 与 to 不能是同一个片段`, {
            code: 'INVALID_VALUE', path: `${basePath}.to`, opIndex: i, op: 'transition', field: 'to', reason: 'from 与 to 必须是两个不同的相邻片段',
          });
        }
        const resolved = resolveTransition(o.type);
        if (!resolved) {
          throw new Wrong(`${where} 不支持的转场类型 "${String(o.type)}"`, {
            code: 'INVALID_TRANSITION_TYPE', path: `${basePath}.type`, opIndex: i, op: 'transition', field: 'type', allowed: [...ALL_TRANSITIONS],
          });
        }
        const duration = o.duration === undefined ? TRANSITION_DEFAULT_DURATION : o.duration;
        if (!(num(duration) && duration >= TRANSITION_MIN_DURATION && duration <= TRANSITION_MAX_DURATION)) {
          throw new Wrong(`${where} 的 duration 必须在 ${TRANSITION_MIN_DURATION}~${TRANSITION_MAX_DURATION} 秒之间`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.duration`, opIndex: i, op: 'transition', field: 'duration',
            min: TRANSITION_MIN_DURATION, max: TRANSITION_MAX_DURATION,
          });
        }
        if (o.ripple !== undefined && typeof o.ripple !== 'boolean') {
          throw new Wrong(`${where} 的 ripple 必须是 true/false`, {
            code: 'INVALID_VALUE', path: `${basePath}.ripple`, opIndex: i, op: 'transition', field: 'ripple', expected: 'true 或 false',
          });
        }
        const ripple = o.ripple !== false;
        const film = now();
        let toFound = findClip(film, rawTo);
        if (!toFound) {
          throw new Wrong(`${where} 的 to 片段 "${rawTo}" 不存在`, {
            code: 'UNKNOWN_CLIP', path: `${basePath}.to`, opIndex: i, op: 'transition', field: 'to', ...(safeClipName(rawTo) ? { clip: rawTo } : {}),
          });
        }
        /* Support chaining transitions on consecutive clips: if `from` was previously split into head + rest, use its rest on the same track. */
        let fromFound = findClip(film, rawFrom);
        const aliasedFrom = tailAlias.get(rawFrom);
        if (aliasedFrom) {
          const restFound = findClip(film, aliasedFrom);
          if (restFound && restFound.t === toFound.t) fromFound = restFound;
        }
        if (!fromFound) {
          throw new Wrong(`${where} 的 from 片段 "${rawFrom}" 不存在`, {
            code: 'UNKNOWN_CLIP', path: `${basePath}.from`, opIndex: i, op: 'transition', field: 'from', ...(safeClipName(rawFrom) ? { clip: rawFrom } : {}),
          });
        }
        if (film.tracks[fromFound.t]?.locked || film.tracks[toFound.t]?.locked) {
          throw new Wrong(`${where} 涉及已锁定的轨道，不能添加转场`, {
            code: 'LOCKED_TRACK', path: basePath, opIndex: i, op: 'transition',
          });
        }
        if (fromFound.t !== toFound.t) {
          throw new Wrong(`${where} 的 from 与 to 必须位于同一轨道`, {
            code: 'TRANSITION_TRACK_MISMATCH', path: basePath, opIndex: i, op: 'transition',
            reason: 'from 与 to 必须在同一条未锁定轨道上相邻',
          });
        }
        const fromClip = fromFound.clip;
        const toClip = toFound.clip;
        const fromKind = clipKind(fromClip);
        const toKind = clipKind(toClip);
        const fromPic = fromKind !== 'sound';
        const toPic = toKind !== 'sound';
        if (fromPic !== toPic) {
          throw new Wrong(`${where} 的 from 与 to 必须同为画面片段或同为音频片段`, {
            code: 'TRANSITION_UNSUPPORTED_KIND', path: basePath, opIndex: i, op: 'transition',
            reason: 'from 与 to 必须同为画面片段或同为音频片段',
          });
        }
        if (!fromPic && (resolved.category === 'cut' || resolved.type === 'dip-white' || (resolved.category === 'overlap' && resolved.kind === 'move'))) {
          throw new Wrong(`${where} 的转场类型 "${resolved.type}" 仅支持画面片段（音频请用 crossfade 或 dip-black）`, {
            code: 'TRANSITION_UNSUPPORTED_KIND', path: `${basePath}.type`, opIndex: i, op: 'transition', field: 'type',
            allowed: ['crossfade', 'dissolve', 'dip-black'],
          });
        }
        const fromAt = Number(fromClip.at ?? 0);
        const toAt = Number(toClip.at ?? 0);
        const fromLen = clipLength(fromClip, durByPath.get(fromClip.src));
        const toLen = clipLength(toClip, durByPath.get(toClip.src));
        if (fromLen == null || toLen == null) {
          throw new Wrong(`${where} 无法得知转场片段的时长，请先明确设置 time`, {
            code: 'INVALID_VALUE', path: basePath, opIndex: i, op: 'transition', reason: '无法计算片段时长，请先为片段设置出点',
          });
        }
        const fromEnd = round(fromAt + fromLen);
        if (Math.abs(toAt - fromEnd) > ADJACENT_TOLERANCE) {
          throw new Wrong(`${where} 的片段 "${fromClip.id}"（结束于 ${fromEnd}s）与 "${toClip.id}"（开始于 ${toAt}s）未相邻，不能添加转场`, {
            code: 'TRANSITION_NOT_ADJACENT', path: basePath, opIndex: i, op: 'transition',
            reason: `from 结束时间与 to 开始时间相差超过 ${ADJACENT_TOLERANCE}s，请先让两段紧邻衔接`,
          });
        }
        const d = round(duration);
        const trackIdx = fromFound.t;

        if (resolved.category === 'cut') {
          const half = round(d / 2);
          if (!(half > 0 && half < fromLen - 0.005 && half < toLen - 0.005)) {
            throw new Wrong(`${where} 的转场时长 ${d}s 过长，单侧需小于相邻两段的最短时长（${round(Math.min(fromLen, toLen))}s）`, {
              code: 'TRANSITION_DURATION_EXCEEDED', path: `${basePath}.duration`, opIndex: i, op: 'transition', field: 'duration',
              max: round(Math.max(TRANSITION_MIN_DURATION, Math.min(fromLen, toLen) * 2 - 0.02)),
            });
          }
          const { out: outP, in: inP } = resolved.preset;
          ops.push({ op: 'keyframes', set: { [outP.name]: outP.body, [inP.name]: inP.body } });
          ops.push({
            op: 'props',
            edits: [
              { clip: fromClip.id, prop: 'style', value: withPresetAnim(fromClip.style, 'out', outP, half) },
              { clip: toClip.id, prop: 'style', value: withPresetAnim(toClip.style, 'in', inP, half) },
            ],
          });
        } else if (resolved.category === 'dip') {
          const half = round(d / 2);
          const fromFade = clipFade(fromClip) ?? [0, 0];
          const toFade = clipFade(toClip) ?? [0, 0];
          if (!(half > 0 && half < fromLen && half < toLen && fromFade[0] + half <= fromLen + 1e-6 && half + toFade[1] <= toLen + 1e-6)) {
            throw new Wrong(`${where} 的转场时长 ${d}s 过长，超出相邻片段可用时长`, {
              code: 'TRANSITION_DURATION_EXCEEDED', path: `${basePath}.duration`, opIndex: i, op: 'transition', field: 'duration',
              max: round(Math.max(TRANSITION_MIN_DURATION, Math.min(fromLen - fromFade[0], toLen - toFade[1]) * 2)),
            });
          }
          ops.push({
            op: 'props',
            edits: [
              { clip: fromClip.id, prop: 'fade', value: [fromFade[0], half] },
              { clip: toClip.id, prop: 'fade', value: [half, toFade[1]] },
            ],
          });
          if (resolved.type === 'dip-white') {
            if (env.hasWhiteTransition === false) {
              throw new Wrong(`${where} 所需的内置白闪转场资源在当前副本中不存在，请改用 dip-black 或 cut-* 转场`, {
                code: 'BUILTIN_ASSET_MISSING', path: `${basePath}.type`, opIndex: i, op: 'transition', field: 'type',
                reason: '当前副本缺少内置白闪转场组件 transitions/white.html，请改用 dip-black 或 cut-*',
              });
            }
            const whiteStart = round(Math.max(0, fromEnd - half));
            const whiteEnd = round(toAt + half);
            const whiteLen = round(whiteEnd - whiteStart);
            const below = film.tracks[trackIdx + 1];
            const canReuseBelow = below && trackKind(below) !== 'audio' && trackFree(below, whiteStart, whiteEnd);
            const whiteId = newClipId('white', used);
            used.add(whiteId);
            ops.push({
              op: 'insert',
              clip: { id: whiteId, src: BUILTIN_WHITE_SRC, time: [0, whiteLen] },
              at: whiteStart,
              ...(canReuseBelow ? { track: trackIdx + 1 } : { newTrack: trackIdx + 1 }),
            });
          }
        } else {
          /* Overlap transitions: dissolve, crossfade, move-* */
          if (toClip.src === BUILTIN_TEXT_SRC || fromClip.src === BUILTIN_TEXT_SRC) {
            throw new Wrong(`${where} 的重叠转场不支持文字组件，请对文字使用 in/out 动画、fade 或 cut-* 转场`, {
              code: 'TRANSITION_UNSUPPORTED_KIND', path: `${basePath}.type`, opIndex: i, op: 'transition', field: 'type',
              allowed: ['dip-black', 'cut-blur', 'cut-flash-zoom', 'cut-zoom-through'],
            });
          }
          const isMove = resolved.kind === 'move';
          const cutAt = toAt;
          const toTime = Array.isArray(toClip.time) ? toClip.time : [0];
          const toIn = Number(toTime[0] ?? 0);
          const toSpeed = clipSpeed(toClip);
          const toDur = durByPath.get(toClip.src);
          const toEndSrc = toTime.length === 2 ? Number(toTime[1]) : round(toIn + toLen * toSpeed);
          const needSrc = d * toSpeed;
          const hasHandle = toKind === 'still'
            ? true
            : toClip.reverse
              ? (num(toDur) && toEndSrc + needSrc <= /** @type {number} */ (toDur) + END_TOLERANCE)
              : toIn >= needSrc - 0.001;
          const canUseHandle = !ripple && hasHandle;
          if (!ripple && !hasHandle) {
            throw new Wrong(`${where} 要求 ripple:false，但入场片段 "${toClip.id}" 缺少足够源素材余量（需要 ${round(needSrc)}s）`, {
              code: 'INSUFFICIENT_HANDLE', path: `${basePath}.ripple`, opIndex: i, op: 'transition', field: 'ripple',
              reason: '入场片段缺少足够源素材余量以保持后续节拍不变，请改用 cut-* / dip-* 转场，或设 ripple:true',
            });
          }
          const maxAllowed = canUseHandle ? Math.min(fromLen, toLen) : Math.min(fromLen, toLen - REST_MIN_SEC);
          if (!(d > 0 && d <= maxAllowed + 1e-6)) {
            throw new Wrong(`${where} 的转场时长 ${d}s 过长，必须小于相邻两段可用时长（最多 ${round(Math.max(0, maxAllowed))}s）`, {
              code: 'TRANSITION_DURATION_EXCEEDED', path: `${basePath}.duration`, opIndex: i, op: 'transition', field: 'duration',
              max: round(Math.max(TRANSITION_MIN_DURATION, maxAllowed)),
            });
          }

          /* Quantize source cut first so slow-motion clips (e.g. speed 0.1) never diverge between head/rest/ripple */
          let actualD = d;
          let headTimeRange;
          let restTimeRange;
          if (canUseHandle) {
            if (toKind === 'still') {
              headTimeRange = [0, d];
            } else if (toClip.reverse) {
              const handleEnd = round(toEndSrc + needSrc);
              actualD = round((handleEnd - toEndSrc) / toSpeed);
              headTimeRange = [round(toEndSrc), handleEnd];
            } else {
              const handleStart = round(Math.max(0, toIn - needSrc));
              actualD = round((toIn - handleStart) / toSpeed);
              headTimeRange = [handleStart, round(toIn)];
            }
          } else {
            if (toKind === 'still') {
              headTimeRange = [0, d];
              restTimeRange = [0, round(toLen - d)];
            } else if (toClip.reverse) {
              const splitSrc = round(toEndSrc - needSrc);
              actualD = round((toEndSrc - splitSrc) / toSpeed);
              headTimeRange = [splitSrc, round(toEndSrc)];
              restTimeRange = [round(toIn), splitSrc];
            } else {
              const splitSrc = round(toIn + needSrc);
              actualD = round((splitSrc - toIn) / toSpeed);
              headTimeRange = [round(toIn), splitSrc];
              restTimeRange = [splitSrc, round(toEndSrc)];
            }
          }
          const headStart = round(cutAt - actualD);
          if (headStart < -0.001) {
            throw new Wrong(`${where} 的转场时长 ${actualD}s 超出切点之前的时间`, {
              code: 'TRANSITION_DURATION_EXCEEDED', path: `${basePath}.duration`, opIndex: i, op: 'transition', field: 'duration',
              max: round(Math.max(TRANSITION_MIN_DURATION, cutAt)),
            });
          }

          /* Choose adjacent track: picture above (trackIdx - 1), sound below (trackIdx + 1) */
          const sideIdx = fromPic ? trackIdx - 1 : trackIdx + 1;
          const sideTrack = sideIdx >= 0 ? film.tracks[sideIdx] : null;
          const sideMatchesRole = sideTrack && (fromPic ? trackKind(sideTrack) !== 'audio' : trackKind(sideTrack) === 'audio');
          const reuseSide = Boolean(sideMatchesRole && trackFree(sideTrack, headStart, cutAt));
          const sideDest = reuseSide ? { track: sideIdx } : { newTrack: fromPic ? trackIdx : trackIdx + 1 };

          const link = toClip.attrs?.['data-link'] ?? toClip.id;
          let headId;
          let restId = null;

          if (canUseHandle) {
            /* Non-ripple with source handle: insert linked head over outgoing clip's tail; incoming clip and everything after stay put! */
            headId = derivedClipId(toClip.id, 'head', used);
            used.add(headId);
            const headClip = clone(toClip);
            headClip.id = headId;
            delete headClip.at;
            headClip.time = headTimeRange;
            /* Clear any clip-level fade/volumeKeys from cloned head; we set transition fade below */
            if (Array.isArray(headClip.overrides)) {
              const filtered = headClip.overrides.filter((/** @type {any} */ ov) => ov?.at !== undefined);
              if (filtered.length) headClip.overrides = filtered;
              else delete headClip.overrides;
            }
            headClip.attrs = { ...(headClip.attrs ?? {}), 'data-link': link };
            if (headClip.style) {
              const hs = headStyle(headClip.style);
              if (hs) headClip.style = hs; else delete headClip.style;
            }
            ops.push({ op: 'insert', clip: headClip, at: Math.max(0, headStart), ...sideDest });
            if (toClip.attrs?.['data-link'] !== link) {
              ops.push({ op: 'props', edits: [{ clip: toClip.id, prop: 'link', value: link }] });
            }
          } else {
            /* Standard OpenFilm one-track overlap: split incoming clip into head (`toClip.id`) + rest (`restId`) */
            headId = toClip.id;
            restId = derivedClipId(toClip.id, '2', used);
            used.add(restId);

            const leftFields = { at: Math.max(0, headStart), start: headTimeRange[0], end: headTimeRange[1], link };
            const rightFields = { at: cutAt, start: restTimeRange[0], end: restTimeRange[1], link };
            ops.push({ op: 'split', clip: toClip.id, left: leftFields, rightId: restId, right: rightFields });
            ops.push({ op: 'move', clip: headId, at: Math.max(0, headStart), ...sideDest });

            if (ripple) {
              const toOrigEnd = round(cutAt + toLen);
              const trackClips = film.tracks[trackIdx].clips ?? [];
              const shifted = trackClips.filter((/** @type {any} */ c) => c.id !== fromClip.id && c.id !== toClip.id && Number(c.at ?? 0) >= toOrigEnd - 0.001);
              if (shifted.length) {
                const shiftedLinks = new Set(shifted.map((/** @type {any} */ c) => c.attrs?.['data-link']).filter(Boolean));
                /** @type {{ clip: string, prop: string, value: number }[]} */
                const rippleEdits = shifted.map((/** @type {any} */ c) => ({
                  clip: c.id, prop: 'at', value: round(Math.max(0, Number(c.at ?? 0) - actualD)),
                }));
                /* Also carry any linked clips/transition heads belonging to shifted clips on other unlocked tracks */
                for (let ti = 0; ti < film.tracks.length; ti++) {
                  if (ti === trackIdx || film.tracks[ti].locked) continue;
                  for (const c of film.tracks[ti].clips ?? []) {
                    const cLink = c.attrs?.['data-link'];
                    if (cLink && shiftedLinks.has(cLink)) {
                      rippleEdits.push({ clip: c.id, prop: 'at', value: round(Math.max(0, Number(c.at ?? 0) - actualD)) });
                    }
                  }
                }
                ops.push({ op: 'props', edits: rippleEdits });
              }
            }
            tailAlias.set(toClip.id, restId);
          }

          /* Apply fades or cut-move keyframes/animations */
          if (isMove) {
            const { move } = resolved;
            /** @type {Record<string, string>} */
            const kfSet = { [move.in.name]: move.in.body };
            if (move.out) kfSet[move.out.name] = move.out.body;
            ops.push({ op: 'keyframes', set: kfSet });
            /** @type {{ clip: string, prop: string, value: any }[]} */
            const edits = [
              { clip: headId, prop: 'style', value: withCutMoveAnim(headStyle(toClip.style), 'in', move.in, actualD) },
              { clip: headId, prop: 'fade', value: [0, 0] },
            ];
            if (move.out) {
              edits.push({ clip: fromClip.id, prop: 'style', value: withCutMoveAnim(fromClip.style, 'out', move.out, actualD) });
            }
            if (restId && toClip.style) {
              const rs = restStyle(toClip.style);
              if (rs !== toClip.style) edits.push({ clip: restId, prop: 'style', value: rs || null });
            }
            ops.push({ op: 'props', edits });
          } else {
            /* Dissolve (picture) or Crossfade (sound) */
            const fromFade = clipFade(fromClip) ?? [0, 0];
            /** @type {{ clip: string, prop: string, value: any }[]} */
            const edits = [{ clip: headId, prop: 'fade', value: [d, 0] }];
            if (fromPic) {
              /* Outgoing picture stays whole underneath incoming head (OpenFilm holds()) */
              if (fromFade[1] > 0) edits.push({ clip: fromClip.id, prop: 'fade', value: [fromFade[0], 0] });
            } else {
              /* Audio crossfade: outgoing fades out, incoming head fades in */
              edits.push({ clip: fromClip.id, prop: 'fade', value: [fromFade[0], d] });
            }
            ops.push({ op: 'props', edits });
          }
        }
        break;
      }
      case 'text': {
        if (env.hasTextAsset === false) {
          throw new Wrong(`${where} 所需的内置文字组件在当前副本中不存在`, {
            code: 'BUILTIN_ASSET_MISSING', path: basePath, opIndex: i, op: 'text',
            reason: '当前副本缺少内置文字组件 saved/openfilm/text-text/text.html',
          });
        }
        onlyKeys(o, TEXT_FIELDS, where, { basePath, opIndex: i, op: 'text' });
        if (typeof o.text !== 'string' || !o.text.trim() || o.text.length > 500) {
          throw new Wrong(`${where} 的 text 必须是非空字符串（不超过 500 字）`, {
            code: 'INVALID_VALUE', path: `${basePath}.text`, opIndex: i, op: 'text', field: 'text', expected: '1~500 字的非空字符串',
          });
        }
        if (/<\s*\/?\s*[a-z!][^>]*>|<\s*script\b|javascript\s*:/i.test(o.text)) {
          throw new Wrong(`${where} 的 text 不能包含 HTML 标签或脚本片段`, {
            code: 'UNSAFE_TEXT', path: `${basePath}.text`, opIndex: i, op: 'text', field: 'text', reason: 'text 仅支持纯文本，不能包含 HTML 标签或脚本',
          });
        }
        if (!(num(o.at) && o.at >= 0)) {
          throw new Wrong(`${where} 的 at 必须是 ≥0 的秒数`, {
            code: 'INVALID_VALUE', path: `${basePath}.at`, opIndex: i, op: 'text', field: 'at', min: 0,
          });
        }
        if (!(num(o.duration) && o.duration >= 0.05 && o.duration <= 600)) {
          throw new Wrong(`${where} 的 duration 必须在 0.05~600 秒之间`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.duration`, opIndex: i, op: 'text', field: 'duration', min: 0.05, max: 600,
          });
        }
        if (o.position != null && o.box != null) {
          throw new Wrong(`${where} 的 position 与 box 不能同时指定`, {
            code: 'CONFLICTING_FIELDS', path: `${basePath}.position`, opIndex: i, op: 'text', field: 'position', reason: 'position 与 box 互斥',
          });
        }
        const position = o.position ?? 'center';
        if (o.position != null && (typeof o.position !== 'string' || !TEXT_POSITIONS.includes(/** @type {any} */ (o.position)))) {
          throw new Wrong(`${where} 的 position 不合法`, {
            code: 'INVALID_VALUE', path: `${basePath}.position`, opIndex: i, op: 'text', field: 'position', allowed: [...TEXT_POSITIONS],
          });
        }
        if (o.box != null) checkBox(o.box, where, `${basePath}.box`, i);

        const stage = now().stage ?? { w: 1920, h: 1080 };
        const defaultSize = Math.max(24, Math.min(180, Math.round(Math.min(stage.w, stage.h) * 0.068)));
        let fontSize = defaultSize;
        if (o.size != null) {
          if (!(num(o.size) && o.size >= 12 && o.size <= 400)) {
            throw new Wrong(`${where} 的 size 必须在 12~400 像素之间`, {
              code: 'OUT_OF_RANGE', path: `${basePath}.size`, opIndex: i, op: 'text', field: 'size', min: 12, max: 400,
            });
          }
          fontSize = o.size;
        }
        let weightStr;
        if (o.weight != null) {
          if (o.weight === 'normal') weightStr = '400';
          else if (o.weight === 'bold') weightStr = '700';
          else if ((num(o.weight) && o.weight >= 100 && o.weight <= 900) || (typeof o.weight === 'string' && /^[1-9]00$/.test(o.weight))) {
            weightStr = String(Math.round(Number(o.weight)));
          } else {
            throw new Wrong(`${where} 的 weight 必须是 100~900 或 normal/bold`, {
              code: 'INVALID_VALUE', path: `${basePath}.weight`, opIndex: i, op: 'text', field: 'weight', expected: '100~900 或 normal / bold',
            });
          }
        }
        let fontCss;
        if (o.font != null) {
          const resolvedFont = resolveTextFont(o.font);
          if (!resolvedFont) {
            throw new Wrong(`${where} 的 font 不在允许字体列表中`, {
              code: 'INVALID_VALUE', path: `${basePath}.font`, opIndex: i, op: 'text', field: 'font', allowed: [...TEXT_FONTS],
            });
          }
          fontCss = resolvedFont.css;
        }
        const color = o.color != null ? checkColor(o.color, `${where} 的 color`, `${basePath}.color`, i) : undefined;
        const strokeColor = o.strokeColor != null ? checkColor(o.strokeColor, `${where} 的 strokeColor`, `${basePath}.strokeColor`, i) : undefined;
        const background = o.background != null ? checkColor(o.background, `${where} 的 background`, `${basePath}.background`, i) : undefined;
        if (o.stroke != null && !(num(o.stroke) && o.stroke >= 0 && o.stroke <= 30)) {
          throw new Wrong(`${where} 的 stroke 必须在 0~30 像素之间`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.stroke`, opIndex: i, op: 'text', field: 'stroke', min: 0, max: 30,
          });
        }
        if (o.letterSpacing != null && !(num(o.letterSpacing) && o.letterSpacing >= -20 && o.letterSpacing <= 100)) {
          throw new Wrong(`${where} 的 letterSpacing 必须在 -20~100 像素之间`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.letterSpacing`, opIndex: i, op: 'text', field: 'letterSpacing', min: -20, max: 100,
          });
        }
        const shadowCss = o.shadow !== undefined ? resolveShadow(o.shadow, `${where} 的 shadow`, `${basePath}.shadow`, i) : undefined;
        let align = o.align;
        if (align != null) {
          if (typeof align !== 'string' || !TEXT_ALIGN.includes(/** @type {any} */ (align))) {
            throw new Wrong(`${where} 的 align 必须是 left / center / right`, {
              code: 'INVALID_VALUE', path: `${basePath}.align`, opIndex: i, op: 'text', field: 'align', allowed: [...TEXT_ALIGN],
            });
          }
        } else if (o.box == null) {
          if (position.endsWith('-left')) align = 'left';
          else if (position.endsWith('-right')) align = 'right';
        }
        if (o.in != null && (typeof o.in !== 'string' || !TEXT_IN.includes(/** @type {any} */ (o.in)))) {
          throw new Wrong(`${where} 的 in 动画不在白名单中`, {
            code: 'INVALID_VALUE', path: `${basePath}.in`, opIndex: i, op: 'text', field: 'in', allowed: [...TEXT_IN],
          });
        }
        if (o.loop != null && (typeof o.loop !== 'string' || !TEXT_LOOP.includes(/** @type {any} */ (o.loop)))) {
          throw new Wrong(`${where} 的 loop 动画不在白名单中`, {
            code: 'INVALID_VALUE', path: `${basePath}.loop`, opIndex: i, op: 'text', field: 'loop', allowed: [...TEXT_LOOP],
          });
        }
        if (o.out != null && (typeof o.out !== 'string' || !TEXT_OUT.includes(/** @type {any} */ (o.out)))) {
          throw new Wrong(`${where} 的 out 动画不在白名单中`, {
            code: 'INVALID_VALUE', path: `${basePath}.out`, opIndex: i, op: 'text', field: 'out', allowed: [...TEXT_OUT],
          });
        }
        if (o.inDuration != null && !(num(o.inDuration) && o.inDuration >= 0.05 && o.inDuration <= 5)) {
          throw new Wrong(`${where} 的 inDuration 必须在 0.05~5 秒之间`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.inDuration`, opIndex: i, op: 'text', field: 'inDuration', min: 0.05, max: 5,
          });
        }
        if (o.outDuration != null && !(num(o.outDuration) && o.outDuration >= 0.05 && o.outDuration <= 5)) {
          throw new Wrong(`${where} 的 outDuration 必须在 0.05~5 秒之间`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.outDuration`, opIndex: i, op: 'text', field: 'outDuration', min: 0.05, max: 5,
          });
        }
        if (o.fade != null) checkProp('fade', o.fade, where, `${basePath}.fade`, i);

        let id;
        if (o.id != null) {
          if (!isClipId(o.id)) {
            throw new Wrong(`${where} 的 id "${String(o.id)}" 不合法：须以英文字母开头，只含字母、数字、- 和 _`, {
              code: 'INVALID_VALUE', path: `${basePath}.id`, opIndex: i, op: 'text', field: 'id',
              reason: 'id 须以英文字母开头，最多 64 个字母、数字、下划线或短横线',
            });
          }
          if (used.has(o.id)) {
            throw new Wrong(`${where} 的 id "${o.id}" 已被其他片段使用`, {
              code: 'DUPLICATE_ID', path: `${basePath}.id`, opIndex: i, op: 'text', field: 'id', clip: o.id,
            });
          }
          id = o.id;
        } else {
          id = newClipId('text', used);
        }
        used.add(id);

        const lines = o.text.split(/\r?\n/).length;
        const box = o.box != null
          ? { x: o.box.x, y: o.box.y, w: o.box.w ?? Math.round(stage.w * 0.8), h: o.box.h ?? Math.max(80, Math.round(fontSize * 1.8 * lines)), ...(o.box.r != null ? { r: o.box.r } : {}) }
          : computeTextBox(position, stage, fontSize, lines);
        const size = {
          w: Math.max(16, Math.min(8192, Math.round(box.w))),
          h: Math.max(16, Math.min(8192, Math.round(box.h))),
        };
        const sizeVh = Math.round(((fontSize * 100) / size.h) * 100) / 100;

        /** @type {Record<string, string>} */
        const rootVars = {
          '--size': `${Math.max(8, Math.min(95, sizeVh))}vh`,
        };
        if (fontCss) rootVars['--font'] = fontCss;
        if (weightStr) rootVars['--weight'] = weightStr;
        if (color) rootVars['--color'] = color;
        if (o.stroke != null) rootVars['--stroke'] = o.stroke > 0 ? `${round(o.stroke)}px` : '0';
        if (strokeColor) rootVars['--stroke-color'] = strokeColor;
        if (shadowCss !== undefined) rootVars['--shadow'] = shadowCss;
        if (background && background.toLowerCase() !== 'none' && background.toLowerCase() !== 'transparent') {
          rootVars['--box'] = background;
          rootVars['--box-pad'] = '0.22em 0.5em';
          rootVars['--box-radius'] = '0.18em';
        }
        if (align) rootVars['--align'] = align;
        if (o.letterSpacing != null) rootVars['--spacing'] = `${round(o.letterSpacing)}px`;
        if (o.in != null) rootVars['--in'] = o.in;
        if (o.inDuration != null) rootVars['--in-time'] = `${round(o.inDuration)}s`;
        if (o.loop != null) rootVars['--loop'] = o.loop;
        if (o.out != null) rootVars['--out'] = o.out;
        if (o.outDuration != null) rootVars['--out-time'] = `${round(o.outDuration)}s`;

        /** @type {any} */
        const out = {
          op: 'insert',
          clip: {
            id,
            src: BUILTIN_TEXT_SRC,
            time: [0, round(o.duration)],
            box,
            size,
            attrs: { 'data-props': TEXT_DATA_PROPS },
            overrides: [
              { at: ':root', style: rootVars },
              { at: '.t', text: o.text },
            ],
          },
          at: round(o.at),
        };
        if (o.track == null && o.newTrack == null) {
          out.newTrack = 0;
        } else {
          trackTarget(o, out, where, basePath, i, 'text');
          trackOrNew(out, where);
        }
        ops.push(out);
        if (o.fade != null) ops.push({ op: 'props', edits: [propEdit(id, 'fade', o.fade)] });
        break;
      }
      case 'page': {
        onlyKeys(o, PAGE_FIELDS, where, { basePath, opIndex: i, op: 'page' });
        if (typeof o.path !== 'string' || !o.path.trim()) {
          throw new Wrong(`${where} 缺少 path（如 "scenes/opening.html"）`, {
            code: 'MISSING_FIELD', path: `${basePath}.path`, opIndex: i, op: 'page', field: 'path',
            reason: '需要指定工程内代码文件相对路径，如 scenes/opening.html 或 shared/fx.js',
          });
        }
        const normPath = normalizeCodePath(o.path);
        if (!isEditableCodePath(normPath)) {
          throw new Wrong(`${where} 的路径不合法`, {
            code: 'INVALID_PAGE_PATH', path: `${basePath}.path`, opIndex: i, op: 'page', field: 'path',
            allowed: [...CODE_DIRS],
            reason: '代码路径须位于 scenes/、mg/、titles/（支持 .html/.htm/.js/.mjs/.css/.svg/.json）或 shared/（支持 .js/.mjs/.css/.svg/.json），最多 3 层子目录，禁止覆盖 film.html、assets/ 或内置目录',
          });
        }
        const isHtml = /\.html?$/i.test(normPath);
        if (o.html !== undefined && o.content !== undefined) {
          throw new Wrong(`${where} 的 html 与 content 只能写一个`, {
            code: 'CONFLICTING_FIELDS', path: `${basePath}.content`, opIndex: i, op: 'page', field: 'content',
            reason: 'html 与 content 字段重复，请只写其中一个',
          });
        }
        if (o.delete != null && typeof o.delete !== 'boolean') {
          throw new Wrong(`${where} 的 delete 必须是 true 或 false`, {
            code: 'INVALID_VALUE', path: `${basePath}.delete`, opIndex: i, op: 'page', field: 'delete', expected: 'true 或 false',
          });
        }
        const rawBody = o.html !== undefined ? o.html : o.content;
        const bodyField = o.html !== undefined ? 'html' : 'content';
        const isDelete = o.delete === true || rawBody === null;
        if (isDelete) {
          if (o.delete === false || (typeof rawBody === 'string' && rawBody.length > 0)) {
            throw new Wrong(`${where} 删除代码文件时不能同时传入代码内容`, {
              code: 'CONFLICTING_FIELDS', path: `${basePath}.delete`, opIndex: i, op: 'page', field: 'delete',
              reason: '删除文件时请设 delete: true（或 html: null），不要同时传入代码字符串',
            });
          }
          workingByPath.delete(normPath);
          pageWriteMap.set(normPath, { path: normPath, content: null, kind: isHtml ? 'page' : 'code' });
          rebuildLookup();
          break;
        }
        if (rawBody === undefined) {
          throw new Wrong(`${where} 缺少代码内容（html 或 content）`, {
            code: 'MISSING_FIELD', path: `${basePath}.${isHtml ? 'html' : 'content'}`, opIndex: i, op: 'page',
            field: isHtml ? 'html' : 'content',
            reason: isHtml ? '请提供完整的 HTML 页面代码（html 字符串）' : '请提供代码文本（content 字符串）',
          });
        }
        if (typeof rawBody !== 'string' || !rawBody.trim()) {
          throw new Wrong(`${where} 的 ${bodyField} 必须是非空代码字符串`, {
            code: 'INVALID_VALUE', path: `${basePath}.${bodyField}`, opIndex: i, op: 'page', field: bodyField,
            reason: '代码内容必须是非空字符串（删除文件请传 delete: true）',
          });
        }
        const byteLen = utf8Encoder.encode(rawBody).length;
        if (byteLen > CODE_FILE_MAX_BYTES) {
          throw new Wrong(`${where} 的代码体积 ${byteLen} 字节超过单文件上限 ${CODE_FILE_MAX_BYTES} 字节`, {
            code: 'OUT_OF_RANGE', path: `${basePath}.${bodyField}`, opIndex: i, op: 'page', field: bodyField,
            min: 1, max: CODE_FILE_MAX_BYTES,
          });
        }
        if (hasExternalNetworkUrl(rawBody)) {
          throw new Wrong(`${where} 包含外部网络链接，工程代码须离线自包含运行`, {
            code: 'UNSAFE_PAGE', path: `${basePath}.${bodyField}`, opIndex: i, op: 'page', field: bodyField,
            reason: '工程页面在本地离线渲染，禁止引用外部 http/https/ws 链接或远程 CDN；请直接编写内联或 shared/ 下的原生 HTML/CSS/JS/SVG/Canvas/WebGL 代码',
          });
        }
        if (o.id != null) {
          /* Page aliases are file lookup keys, so OpenFilm accepts numeric-leading names here. Clip ids remain
             letter-leading when an iframe is inserted onto the timeline. */
          if (typeof o.id !== 'string' || !/^[A-Za-z0-9][\w-]{0,63}$/.test(o.id)) {
            throw new Wrong(`${where} 的 id 不合法：须以英文字母或数字开头，只含字母、数字、- 和 _`, {
              code: 'INVALID_VALUE', path: `${basePath}.id`, opIndex: i, op: 'page', field: 'id',
              reason: 'page.id 须以英文字母或数字开头，最多 64 个字母、数字、下划线或短横线',
            });
          }
          if (!isHtml) {
            throw new Wrong(`${where} 不是 HTML 页面，不能设置素材别名 id`, {
              code: 'INVALID_VALUE', path: `${basePath}.id`, opIndex: i, op: 'page', field: 'id',
              reason: '仅 .html/.htm 页面可设置 id 供 insert 引用；shared/ 脚本或样式请在 HTML 中用相对路径引入',
            });
          }
        }
        let dur;
        if (o.duration != null) {
          if (!isHtml) {
            throw new Wrong(`${where} 的 duration 仅适用于 .html/.htm 页面`, {
              code: 'INVALID_VALUE', path: `${basePath}.duration`, opIndex: i, op: 'page', field: 'duration',
              reason: 'duration 仅适用于 .html/.htm 页面',
            });
          }
          if (!(num(o.duration) && o.duration >= 0.05 && o.duration <= 3600)) {
            throw new Wrong(`${where} 的 duration 必须在 0.05~3600 秒之间`, {
              code: 'OUT_OF_RANGE', path: `${basePath}.duration`, opIndex: i, op: 'page', field: 'duration',
              min: 0.05, max: 3600,
            });
          }
          dur = round(o.duration);
        }
        let w, h;
        if (o.w != null || o.h != null) {
          if (!isHtml) {
            throw new Wrong(`${where} 的 w/h 仅适用于 .html/.htm 页面`, {
              code: 'INVALID_VALUE', path: `${basePath}.w`, opIndex: i, op: 'page', field: 'w',
              reason: 'w/h 仅适用于 .html/.htm 页面',
            });
          }
          if (!Number.isInteger(o.w) || !Number.isInteger(o.h) || o.w < 16 || o.w > 8192 || o.h < 16 || o.h > 8192) {
            const badDim = !Number.isInteger(o.w) || o.w < 16 || o.w > 8192 ? 'w' : 'h';
            throw new Wrong(`${where} 的 w 和 h 必须同时指定为 16~8192 的整数像素`, {
              code: 'OUT_OF_RANGE', path: `${basePath}.${badDim}`, opIndex: i, op: 'page', field: badDim,
              min: 16, max: 8192,
            });
          }
          w = o.w;
          h = o.h;
        }
        if (isHtml) {
          checkOpenFilmHtmlProtocol(rawBody, where, `${basePath}.${bodyField}`, i);
          /** @type {Asset & { alias?: string }} */
          const pageAsset = {
            id: assetId(normPath),
            path: normPath,
            kind: 'page',
            ...(o.id ? { alias: o.id } : {}),
            ...(dur != null ? { dur } : {}),
            ...(w != null && h != null ? { w, h } : {}),
          };
          workingByPath.set(normPath, pageAsset);
          rebuildLookup();
        }
        pageWriteMap.set(normPath, { path: normPath, content: rawBody, kind: isHtml ? 'page' : 'code' });
        break;
      }
      default:
        throw new Wrong(`${where} 是不支持的操作 "${String(o.op)}"。支持：insert、move、remove、split、props、set、track、stage、reorder、clear、transition、text、page`, {
          code: 'UNSUPPORTED_OP',
          path: `${basePath}.op`,
          opIndex: i,
          ...(safeFieldName(o.op) ? { field: safeFieldName(o.op) } : {}),
          allowed: ['insert', 'move', 'remove', 'split', 'props', 'set', 'track', 'stage', 'reorder', 'clear', 'transition', 'text', 'page'],
        });
    }
  });
  return ops;
}

/**
 * The film with `ops` applied by OpenFilm's own code, on a copy. Its refusal is said with the plan's operation it
 * came from (the first prefix of the ops that fails).
 */
function simulate(/** @type {any} */ before, /** @type {any[]} */ ops, /** @type {Env['applyOps']} */ applyOps) {
  try { return applyOps(clone(before), clone(ops)); }
  catch (e) {
    let k = 1;
    for (; k <= ops.length; k++) { try { applyOps(clone(before), clone(ops.slice(0, k))); } catch { break; } }
    const msg = e instanceof Error ? e.message : String(e);
    const failedOp = ops[Math.min(k, ops.length) - 1]?.op;
    let reason = '被 OpenFilm 拒绝';
    if (/is not in film\.html any more/.test(msg)) reason = '引用的片段不存在';
    else if (/^no track/.test(msg)) reason = '指定的轨道号不存在';
    else if (/src Studio can play/.test(msg)) reason = '素材格式不支持';
    else if (/reverse is available on video/.test(msg)) reason = 'reverse 仅支持视频片段';
    throw new Wrong(`执行到第 ${Math.min(k, ops.length)} 个原生操作（${failedOp}）时被 OpenFilm 拒绝：${translate(msg)}`, {
      code: 'NATIVE_REFUSED',
      path: 'ops',
      ...(safeFieldName(failedOp) ? { op: failedOp } : {}),
      reason,
    });
  }
}

/** OpenFilm's own words for a refused edit, with a Chinese gloss for the common ones. @param {string} msg */
function translate(msg) {
  if (/is not in film\.html any more/.test(msg)) return `${msg}（引用的片段不存在）`;
  if (/^no track/.test(msg)) return `${msg}（轨道号不存在）`;
  if (/src Studio can play/.test(msg)) return `${msg}（素材格式不支持）`;
  return msg;
}

/** What is wrong with the film the plan makes, in the person's words (none: it may be written). */
function checkResult(/** @type {any} */ before, /** @type {any} */ after, /** @type {Env} */ env) {
  /** @type {string[]} */
  const errors = [];
  /** @type {ErrorDetail[]} */
  const errorDetails = [];
  const pushErr = (/** @type {string} */ msg, /** @type {ErrorDetail} */ detail) => {
    errors.push(msg);
    errorDetails.push(detail);
  };
  const durOf = new Map(env.assets.map((a) => [a.path, a.dur]));
  const known = new Map(env.assets.map((a) => [a.path, a]));
  const was = new Map();
  for (const t of before.tracks ?? []) for (const c of t.clips ?? []) was.set(c.id, stable(c));

  /* locked tracks: each as it was, every clip and flag (found by its clips or its caption file) */
  for (const t of before.tracks ?? []) {
    if (!t.locked) continue;
    const key = t.captions ? `cap:${t.captions.src}` : `clip:${t.clips?.[0]?.id}`;
    const same = (after.tracks ?? []).find((/** @type {any} */ u) => (t.captions ? `cap:${u.captions?.src}` : `clip:${u.clips?.[0]?.id}`) === key);
    if (!same || stable(same) !== stable(t)) {
      pushErr(
        `方案会修改已锁定的轨道（含片段 ${t.clips?.map((/** @type {any} */ c) => c.id).join(', ') || t.captions?.src}）。锁定轨道不能被 AI 修改，请让 AI 避开它，或先在 OpenFilm 中解锁。`,
        { code: 'LOCKED_TRACK', path: 'tracks' },
      );
    }
  }

  const changedTracks = new Set();
  (after.tracks ?? []).forEach((/** @type {any} */ t, /** @type {number} */ ti) => {
    for (const c of t.clips ?? []) {
      if (was.get(c.id) === stable(c)) continue;
      changedTracks.add(ti);
      const label = `片段 "${c.id}"`;
      const clipId = safeClipName(c.id);
      if (t.locked) {
        pushErr(`${label} 被放到了已锁定的轨道 ${ti} 上`, { code: 'LOCKED_TRACK', path: `tracks[${ti}]`, ...(clipId ? { clip: clipId } : {}) });
        continue;
      }
      if (!was.has(c.id) || (findClip(before, c.id)?.clip.src !== c.src)) {
        if (!known.has(c.src) && !BUILTIN_SRCS.has(c.src)) {
          pushErr(`${label} 引用的文件 "${c.src}" 不在工程素材中`, { code: 'UNKNOWN_ASSET', path: `tracks[${ti}]`, ...(clipId ? { clip: clipId } : {}) });
        }
      }
      const kind = clipKind(c);
      const audioSeconds = c.sound ? known.get(c.src)?.audioSeconds : undefined;
      if (audioSeconds === 0) {
        pushErr(`${label} 的视频没有音轨`, { code: 'NO_AUDIO', path: `tracks[${ti}]`, ...(clipId ? { clip: clipId } : {}) });
      }
      const dur = audioSeconds ?? durOf.get(c.src);
      if (c.at != null && !(num(c.at) && c.at >= 0)) {
        pushErr(`${label} 的开始时间 at=${c.at} 不合法`, { code: 'INVALID_VALUE', path: `tracks[${ti}].at`, ...(clipId ? { clip: clipId } : {}) });
      }
      if (c.time != null) {
        const ok = Array.isArray(c.time) && c.time.length >= 1 && c.time.length <= 2 && c.time.every((/** @type {unknown} */ x) => num(x) && /** @type {number} */ (x) >= 0) && (c.time.length < 2 || c.time[1] > c.time[0]);
        if (!ok) {
          pushErr(`${label} 的入出点 ${JSON.stringify(c.time)} 不合法（出点必须大于入点，且都 ≥0）`, { code: 'INVALID_VALUE', path: `tracks[${ti}].time`, ...(clipId ? { clip: clipId } : {}) });
        } else if ((kind === 'video' || kind === 'sound') && num(dur)) {
          if (c.time[0] >= /** @type {number} */ (dur)) {
            pushErr(`${label} 的入点 ${c.time[0]}s 超出素材时长 ${dur}s`, { code: 'OUT_OF_RANGE', path: `tracks[${ti}].time[0]`, ...(clipId ? { clip: clipId } : {}), max: dur });
          }
          if (c.time.length === 2 && c.time[1] > /** @type {number} */ (dur) + END_TOLERANCE) {
            pushErr(`${label} 的出点 ${c.time[1]}s 超出素材时长 ${dur}s`, { code: 'OUT_OF_RANGE', path: `tracks[${ti}].time[1]`, ...(clipId ? { clip: clipId } : {}), max: dur });
          }
        }
      }
      if (kind === 'still' && !(Array.isArray(c.time) && c.time.length === 2)) {
        pushErr(`${label} 是图片，必须有 time:[0, 显示秒数]`, { code: 'MISSING_FIELD', path: `tracks[${ti}].time`, ...(clipId ? { clip: clipId } : {}) });
      }
      if (kind === 'page' && !num(dur) && !(Array.isArray(c.time) && c.time.length === 2)) {
        pushErr(`${label} 是没有固定时长的页面，必须有 time:[0, 显示秒数]`, { code: 'MISSING_FIELD', path: `tracks[${ti}].time`, ...(clipId ? { clip: clipId } : {}) });
      }
      if (c.speed != null && !(num(c.speed) && c.speed >= SPEED_MIN && c.speed <= SPEED_MAX)) {
        pushErr(`${label} 的速度 ${c.speed} 超出 ${SPEED_MIN}~${SPEED_MAX}`, { code: 'OUT_OF_RANGE', path: `tracks[${ti}].speed`, ...(clipId ? { clip: clipId } : {}), min: SPEED_MIN, max: SPEED_MAX });
      }
      if (c.volume != null && !(num(c.volume) && c.volume >= 0 && c.volume <= VOLUME_MAX)) {
        pushErr(`${label} 的音量 ${c.volume} 超出 0~${VOLUME_MAX}`, { code: 'OUT_OF_RANGE', path: `tracks[${ti}].volume`, ...(clipId ? { clip: clipId } : {}), min: 0, max: VOLUME_MAX });
      }
      const len = clipLength(c, dur);
      if (len != null && len < 0.02) {
        pushErr(`${label} 在成片上的时长只有 ${len}s，太短了`, { code: 'OUT_OF_RANGE', path: `tracks[${ti}].time`, ...(clipId ? { clip: clipId } : {}), min: 0.02 });
      }
      if (c.style != null) {
        try { checkStyle(c.style, label, `tracks[${ti}].style`); }
        catch (e) { pushErr(/** @type {Error} */ (e).message, /** @type {Wrong} */ (e).detail ?? { code: 'UNSAFE_STYLE', path: `tracks[${ti}].style` }); }
      }
    }
  });

  /* no two clips overlapping on a track the plan changed (SPEC §1: a track's clips do not overlap; 1 ms touching) */
  for (const ti of changedTracks) {
    const clips = [...(after.tracks[ti].clips ?? [])].map((c) => ({ c, at: Number(c.at ?? 0), len: clipLength(c, durOf.get(c.src)) }))
      .sort((a, b) => a.at - b.at);
    for (let k = 1; k < clips.length; k++) {
      const prev = clips[k - 1], cur = clips[k];
      if (prev.len == null) continue;
      const overlap = round(prev.at + prev.len - cur.at);
      if (overlap > 0.001) {
        pushErr(
          `轨道 ${ti} 上片段 "${prev.c.id}"（${prev.at}s~${round(prev.at + prev.len)}s）与 "${cur.c.id}"（从 ${cur.at}s 开始）重叠 ${overlap}s。同一轨道片段不能重叠，请调整 at 或放到其他轨道`,
          { code: 'OVERLAP', path: `tracks[${ti}]`, ...(safeClipName(cur.c.id) ? { clip: cur.c.id } : {}) },
        );
      }
    }
  }
  if (after.stage && !(Number.isInteger(after.stage.w) && Number.isInteger(after.stage.h))) {
    pushErr('画布尺寸不合法', { code: 'INVALID_VALUE', path: 'stage' });
  }
  /* Deduplicate errors while keeping corresponding errorDetails aligned */
  const seen = new Set();
  /** @type {string[]} */
  const uniqueErrors = [];
  /** @type {ErrorDetail[]} */
  const uniqueDetails = [];
  for (let idx = 0; idx < errors.length && uniqueErrors.length < 30; idx++) {
    if (seen.has(errors[idx])) continue;
    seen.add(errors[idx]);
    uniqueErrors.push(errors[idx]);
    uniqueDetails.push(errorDetails[idx]);
  }
  return { errors: uniqueErrors, errorDetails: uniqueDetails };
}

/** What the plan does, counted: clips added, taken away and changed; tracks; the film's length after. */
function statsOf(
  /** @type {any} */ before,
  /** @type {any} */ after,
  /** @type {Env} */ env,
  /** @type {readonly { path: string, content: string | null, kind: string }[]} */ pageWrites = [],
) {
  const durOf = new Map(env.assets.map((a) => [a.path, a.dur]));
  const was = new Map();
  let durationBefore = 0;
  for (const t of before.tracks ?? []) for (const c of t.clips ?? []) {
    was.set(c.id, stable(c));
    const len = clipLength(c, durOf.get(c.src));
    if (len != null) durationBefore = Math.max(durationBefore, Number(c.at ?? 0) + len);
  }
  const now = new Map();
  let duration = 0;
  /** @type {{ track: number, start: number, end: number }[]} */
  const gaps = [];
  (after.tracks ?? []).forEach((/** @type {any} */ t, /** @type {number} */ ti) => {
    const items = [];
    for (const c of t.clips ?? []) {
      now.set(c.id, stable(c));
      const at = Number(c.at ?? 0);
      const len = clipLength(c, durOf.get(c.src));
      if (len != null) {
        duration = Math.max(duration, at + len);
        items.push({ at, end: round(at + len) });
      }
    }
    if (trackKind(t) === 'video' && items.length > 1) {
      items.sort((a, b) => a.at - b.at);
      for (let k = 1; k < items.length && gaps.length < 10; k++) {
        if (items[k].at - items[k - 1].end > 0.01) {
          gaps.push({ track: ti, start: items[k - 1].end, end: round(items[k].at) });
        }
      }
    }
  });
  const durBefore = round(durationBefore);
  const durAfter = round(duration);
  const pagesWritten = pageWrites.filter((p) => p.content !== null).map((p) => p.path);
  const pagesDeleted = pageWrites.filter((p) => p.content === null).map((p) => p.path);
  return {
    inserted: [...now.keys()].filter((id) => !was.has(id)),
    removed: [...was.keys()].filter((id) => !now.has(id)),
    changed: [...now.keys()].filter((id) => was.has(id) && was.get(id) !== now.get(id)),
    tracksBefore: (before.tracks ?? []).length,
    tracksAfter: (after.tracks ?? []).length,
    duration: durAfter,
    durationBefore: durBefore,
    durationAfter: durAfter,
    timelineDelta: round(durAfter - durBefore),
    ...(gaps.length ? { gaps } : {}),
    ...(pagesWritten.length ? { pagesWritten } : {}),
    ...(pagesDeleted.length ? { pagesDeleted } : {}),
  };
}

/** A plan's fingerprint, to know one applied already (FNV-1a over its ops). @param {any} plan */
export function planHash(plan) {
  const text = stable({ project: plan?.project, rev: plan?.rev, ops: plan?.ops });
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

export { assetId };
