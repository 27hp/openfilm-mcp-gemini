// @ts-check
/**
 * Single source of truth for OpenFilm AI Workbench 2.0 protocol capabilities,
 * native OpenFilm 0.5.8 transition presets, built-in text component presets,
 * and allowed field/property whitelists.
 *
 * Security boundary: every @keyframes body and CSS value here uses only static,
 * OpenFilm-validated CSS properties (translate, scale, rotate, opacity, filter,
 * clip-path) — never `transform`, `left/top/width/height`, `url()`, or scripts.
 */

export const BUILTIN_TEXT_SRC = 'saved/openfilm/text-text/text.html';
export const BUILTIN_WHITE_SRC = 'transitions/white.html';

/** Exact `data-props` from OpenFilm 0.5.8 `library/text/text/saved.json` so `ops.mjs` keeps `--clip-length`. */
export const TEXT_DATA_PROPS = JSON.stringify([
  { name: 'Text', type: 'text', at: '.t' },
  { name: 'Color', type: 'var', var: '--color' },
  { name: 'Size', type: 'var', var: '--size' },
  { name: 'Font', type: 'var', var: '--font' },
  { name: 'Length', type: 'var', var: '--clip-length' },
]);

/** Exact `WHITE_PAGE` from OpenFilm 0.5.8 `plugins/film/src/lib/transitions.ts`. */
export const WHITE_PAGE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>White</title>
<style>html, body { margin: 0; height: 100%; background: #fff; }</style>
</head>
<body>
<script>
/* a still white picture, under a dip to white (OpenFilm Studio's Transitions) */
window.film = { frame() {} };
</script>
</body>
</html>
`;

export const BUILTIN_ASSET_SRCS = Object.freeze([BUILTIN_TEXT_SRC, BUILTIN_WHITE_SRC]);

export const CODE_DIRS = Object.freeze(['scenes', 'mg', 'titles', 'shared', 'lib', 'components', 'utils', 'scripts', 'styles', 'shaders']);
export const CODE_FILE_MAX_BYTES = 128 * 1024;
export const PAGE_FIELDS = Object.freeze([
  'op', 'id', 'path', 'html', 'content', 'duration', 'w', 'h', 'delete',
]);
export const SFX_FIELDS = Object.freeze([
  'op', 'id', 'cid', 'query', 'at', 'duration', 'volume', 'fade', 'volumeKeys', 'speed', 'track', 'newTrack',
]);
export const LIBRARY_FIELDS = Object.freeze([
  'op', 'id', 'kind', 'cid', 'query', 'sec',
]);
export const BUILTIN_SFX_PRESETS = Object.freeze([
  { cid: 'sound/whoosh', zh: '快速转场呼啸', dur: 0.7 },
  { cid: 'sound/airy-outward-whoosh-7c1e4b', zh: '轻盈外扩呼啸', dur: 1.2 },
  { cid: 'sound/airy-light-whoosh-387701', zh: '光影掠过长呼啸', dur: 2.48 },
  { cid: 'sound/cinematic-low-impact-hit-d87f8c', zh: '电影感低频撞击', dur: 1.6 },
  { cid: 'sound/cinematic-impact-boom-87a019', zh: '电影感重击轰鸣', dur: 2.48 },
  { cid: 'sound/boom-trailer', zh: '预告片超重低音落版', dur: 5.2 },
  { cid: 'sound/sub-bass-drop-db8204', zh: '低频沉压下潜', dur: 0.84 },
  { cid: 'sound/riser', zh: '高潮前上升蓄力音', dur: 2.2 },
  { cid: 'sound/airy-breath-riser-bc24ed', zh: '空灵气息蓄力上升', dur: 1.48 },
  { cid: 'sound/camera-shutter', zh: '清脆相机快门', dur: 0.355 },
  { cid: 'sound/film-cut-click-c2baaa', zh: '胶片剪辑切点咔哒', dur: 2.48 },
  { cid: 'sound/digital-glitch-pop-d4369a', zh: '数字故障短促爆音', dur: 0.48 },
  { cid: 'sound/digital-buffer-glitch-2bc2b7', zh: '科技数据流故障撕裂', dur: 2.48 },
  { cid: 'sound/bright-ui-pop-de5211', zh: '清脆弹跳UI提示', dur: 2.48 },
  { cid: 'sound/soft-bell-ding-2d7589', zh: '柔和清脆提示铃叮', dur: 0.88 },
  { cid: 'sound/dry-leaf-rustle-breeze-6c256e', zh: '自然微风沙沙', dur: 1.6 },
  { cid: 'sound/busy-city-traffic-b2fffc', zh: '城市街景车流环境音', dur: 12 },
  { cid: 'sound/distant-night-traffic-wash-4aa469', zh: '深夜城市远处车流', dur: 12 },
]);
export const BUILTIN_MUSIC_PRESETS = Object.freeze([
  { cid: 'music/cinematic-electronic-ambient-cae50d', zh: '电影感电子氛围配乐', dur: 59.037, bpm: 113 },
  { cid: 'music/hopeful-orchestral-electronica-08d32f', zh: '大气管弦电子宣传片配乐', dur: 60.029, bpm: 85 },
  { cid: 'music/epic-industrial-documentary-ab9d18', zh: '史诗节奏纪录片配乐', dur: 44, bpm: 107 },
  { cid: 'music/modern-product-pulse-bfaaee', zh: '现代科技产品律动', dur: 60.029, bpm: 112 },
  { cid: 'music/city-run', zh: '动感现代城市节奏配乐', dur: 34.7 },
  { cid: 'music/hopeful-city-strings-823e7f', zh: '温暖希望城市弦乐', dur: 30.041 },
  { cid: 'music/calm-documentary-piano-a085d0', zh: '人文纪录片平静钢琴', dur: 39.027, bpm: 96 },
  { cid: 'music/rainy-night-lo-fi-beat-097461', zh: '雨夜Lo-Fi松弛节拍', dur: 15.047, bpm: 70 },
]);

const CODE_SEG_RE = /^[A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff ._-]{0,80}$/;
const CODE_EXT_RE = /\.(?:html?|js|mjs|css|svg|json|glsl|wgsl)$/i;
const HTML_EXT_RE = /\.html?$/i;

/** Normalize a candidate project-relative code file path (without validating). */
export function normalizeCodePath(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Check whether `rel` is a safe, OpenFilm-discoverable project-relative path for AI-authored
 * HTML / Web / DOM / SVG / Canvas / WebGL motion graphics pages or companion modules.
 * - `.html`/`.htm` pages live under `scenes/`, `mg/`, or `titles/` (depth <= 3 folders so OpenFilm `listFiles` indexes them).
 * - Companion `.js`/`.mjs`/`.css`/`.svg`/`.json` files may live under `scenes/`, `mg/`, `titles/`, or the companion directories listed in CODE_DIRS.
 * - Never touches `film.html`, `assets/`, `saved/`, `transitions/`, or `.openfilm/`.
 */
export function isEditableCodePath(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 160) return false;
  if (rel.includes('\\') || rel.startsWith('/') || rel.endsWith('/') || rel.includes('//') || rel.includes(':')) return false;
  const parts = rel.split('/');
  if (parts.length < 2 || parts.length > 4) return false;
  const root = parts[0];
  if (!CODE_DIRS.includes(/** @type {any} */ (root))) return false;
  for (const seg of parts) {
    if (!CODE_SEG_RE.test(seg) || seg.endsWith('.') || seg.endsWith(' ') || seg.includes('..')) return false;
  }
  const leaf = parts[parts.length - 1];
  if (!CODE_EXT_RE.test(leaf)) return false;
  if (HTML_EXT_RE.test(leaf) && !['scenes', 'mg', 'titles'].includes(root)) return false;
  return true;
}

export const FIT_MODES = Object.freeze(['cover', 'contain']);

export const CLIP_FIELDS = Object.freeze([
  'src', 'id', 'time', 'speed', 'volume', 'sound', 'box', 'size', 'fit', 'style', 'reverse', 'fade', 'volumeKeys', 'in', 'out', 'name',
]);

export const PROP_NAMES = Object.freeze([
  'at', 'start', 'end', 'speed', 'volume', 'fade', 'volumeKeys', 'reverse', 'disabled', 'track', 'box', 'style', 'name',
]);

export const SET_FIELDS = Object.freeze(['at', 'time', 'box', 'volume', 'speed', 'reverse']);
export const TRACK_FIELDS = Object.freeze(['hidden', 'muted']);

export const TRANSITION_FIELDS = Object.freeze(['op', 'from', 'to', 'type', 'duration', 'ripple']);
export const TRANSITION_DEFAULT_DURATION = 0.4;
export const TRANSITION_MIN_DURATION = 0.05;
export const TRANSITION_MAX_DURATION = 5;

export const TEXT_FIELDS = Object.freeze([
  'op', 'id', 'text', 'at', 'duration', 'track', 'newTrack', 'position', 'box',
  'font', 'size', 'weight', 'color', 'stroke', 'strokeColor', 'shadow', 'background',
  'align', 'letterSpacing', 'in', 'inDuration', 'loop', 'out', 'outDuration', 'fade',
]);

export const TEXT_POSITIONS = Object.freeze([
  'center', 'top', 'bottom', 'lower-third', 'top-left', 'top-right', 'bottom-left', 'bottom-right',
]);

export const TEXT_ALIGN = Object.freeze(['left', 'center', 'right']);

/** Exact 15 entrance animations from OpenFilm 0.5.8 `library/text/text/files/text.html`. */
export const TEXT_IN = Object.freeze([
  'none', 'fade', 'rise', 'drop', 'pop', 'zoom', 'blur', 'slide-left', 'slide-right',
  'wipe', 'type', 'stamp', 'spin-in', 'flip-in', 'bounce-in',
]);

/** Exact 8 loop animations from OpenFilm 0.5.8 `library/text/text/files/text.html`. */
export const TEXT_LOOP = Object.freeze([
  'none', 'float', 'pulse', 'wiggle', 'shake', 'breathe', 'swing', 'flicker',
]);

/** Exact 8 exit animations from OpenFilm 0.5.8 `library/text/text/files/text.html`. */
export const TEXT_OUT = Object.freeze([
  'none', 'fade-out', 'sink', 'lift', 'shrink', 'blur-out', 'wipe-out', 'zoom-out',
]);

const FALLBACK_SANS = "'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'Hiragino Sans GB', sans-serif";
const FALLBACK_SERIF = "'Songti SC', 'SimSun', 'Noto Serif SC', Georgia, serif";
const FALLBACK_MONO = "ui-monospace, 'Cascadia Mono', Consolas, monospace";

/** Built-in and safe system fonts accepted by `op: "text"`. */
export const TEXT_FONT_STACKS = Object.freeze({
  SmileySans: `'Smiley Sans', ${FALLBACK_SANS}`,
  ZCOOLKuaiLe: `'ZCOOL KuaiLe', ${FALLBACK_SANS}`,
  'PingFang SC': `'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif`,
  'Microsoft YaHei': `'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', sans-serif`,
  'Noto Sans SC': `'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif`,
  'sans-serif': FALLBACK_SANS,
  serif: FALLBACK_SERIF,
  monospace: FALLBACK_MONO,
});

export const TEXT_FONT_ALIASES = Object.freeze({
  'smiley sans': 'SmileySans',
  smileysans: 'SmileySans',
  '得意黑': 'SmileySans',
  'zcool kuaile': 'ZCOOLKuaiLe',
  zcoolkuaile: 'ZCOOLKuaiLe',
  '站酷快乐体': 'ZCOOLKuaiLe',
  'pingfang sc': 'PingFang SC',
  'microsoft yahei': 'Microsoft YaHei',
  '微软雅黑': 'Microsoft YaHei',
  'noto sans sc': 'Noto Sans SC',
  '思源黑体': 'Noto Sans SC',
  'sans-serif': 'sans-serif',
  sans: 'sans-serif',
  serif: 'serif',
  monospace: 'monospace',
  mono: 'monospace',
});

export const TEXT_FONTS = Object.freeze(Object.keys(TEXT_FONT_STACKS));

/** Resolve a requested font name into a canonical CSS font-family stack, or null if not allowed. */
export function resolveTextFont(font) {
  if (typeof font !== 'string') return null;
  const trimmed = font.trim();
  if (!trimmed) return null;
  if (Object.hasOwn(TEXT_FONT_STACKS, trimmed)) {
    return { key: trimmed, css: TEXT_FONT_STACKS[/** @type {keyof typeof TEXT_FONT_STACKS} */ (trimmed)] };
  }
  const alias = TEXT_FONT_ALIASES[/** @type {keyof typeof TEXT_FONT_ALIASES} */ (trimmed.toLowerCase())];
  if (alias) {
    return { key: alias, css: TEXT_FONT_STACKS[/** @type {keyof typeof TEXT_FONT_STACKS} */ (alias)] };
  }
  return null;
}

/**
 * Non-overlapping camera-move cut transitions (`cut-*`):
 * Compiled via OpenFilm `withPreset` conventions (`motion-out-<type>` on outgoing clip,
 * `motion-in-<type>` on incoming clip) — clips do NOT move, keeping beat alignment exact.
 */
export const CUT_TRANSITIONS = Object.freeze({
  'cut-blur': {
    out: { name: 'motion-out-cut-blur', ease: 'cubic-bezier(0.55, 0, 1, 1)', body: '0% { filter: blur(0px) } 100% { filter: blur(18px) }' },
    in: { name: 'motion-in-cut-blur', ease: 'cubic-bezier(0, 0, 0.45, 1)', body: '0% { filter: blur(18px) } 100% { filter: blur(0px) }' },
  },
  'cut-zoom-through': {
    out: { name: 'motion-out-cut-zoom-through', ease: 'cubic-bezier(0.65, 0, 1, 1)', body: '0% { scale: 1; filter: blur(0px) } 100% { scale: 1.45; filter: blur(8px) }' },
    in: { name: 'motion-in-cut-zoom-through', ease: 'cubic-bezier(0, 0, 0.35, 1)', body: '0% { scale: 0.72; filter: blur(8px) } 100% { scale: 1; filter: blur(0px) }' },
  },
  'cut-pull-back': {
    out: { name: 'motion-out-cut-pull-back', ease: 'cubic-bezier(0.65, 0, 1, 1)', body: '0% { scale: 1; filter: blur(0px) } 100% { scale: 0.72; filter: blur(8px) }' },
    in: { name: 'motion-in-cut-pull-back', ease: 'cubic-bezier(0, 0, 0.35, 1)', body: '0% { scale: 1.45; filter: blur(8px) } 100% { scale: 1; filter: blur(0px) }' },
  },
  'cut-flash-zoom': {
    out: { name: 'motion-out-cut-flash-zoom', ease: 'cubic-bezier(0.65, 0, 1, 1)', body: '0% { scale: 1; filter: brightness(1) } 100% { scale: 1.28; filter: brightness(2.2) }' },
    in: { name: 'motion-in-cut-flash-zoom', ease: 'cubic-bezier(0, 0, 0.35, 1)', body: '0% { scale: 0.85; filter: brightness(2.2) } 100% { scale: 1; filter: brightness(1) }' },
  },
  'cut-whip-left': {
    out: { name: 'motion-out-cut-whip-left', ease: 'cubic-bezier(0.7, 0, 1, 1)', body: '0% { translate: 0 0; filter: blur(0px) } 100% { translate: -35vw 0; filter: blur(14px) }' },
    in: { name: 'motion-in-cut-whip-left', ease: 'cubic-bezier(0, 0, 0.3, 1)', body: '0% { translate: 35vw 0; filter: blur(14px) } 100% { translate: 0 0; filter: blur(0px) }' },
  },
  'cut-whip-right': {
    out: { name: 'motion-out-cut-whip-right', ease: 'cubic-bezier(0.7, 0, 1, 1)', body: '0% { translate: 0 0; filter: blur(0px) } 100% { translate: 35vw 0; filter: blur(14px) }' },
    in: { name: 'motion-in-cut-whip-right', ease: 'cubic-bezier(0, 0, 0.3, 1)', body: '0% { translate: -35vw 0; filter: blur(14px) } 100% { translate: 0 0; filter: blur(0px) }' },
  },
  'cut-whip-up': {
    out: { name: 'motion-out-cut-whip-up', ease: 'cubic-bezier(0.7, 0, 1, 1)', body: '0% { translate: 0 0; filter: blur(0px) } 100% { translate: 0 -35vh; filter: blur(14px) }' },
    in: { name: 'motion-in-cut-whip-up', ease: 'cubic-bezier(0, 0, 0.3, 1)', body: '0% { translate: 0 35vh; filter: blur(14px) } 100% { translate: 0 0; filter: blur(0px) }' },
  },
  'cut-whip-down': {
    out: { name: 'motion-out-cut-whip-down', ease: 'cubic-bezier(0.7, 0, 1, 1)', body: '0% { translate: 0 0; filter: blur(0px) } 100% { translate: 0 35vh; filter: blur(14px) }' },
    in: { name: 'motion-in-cut-whip-down', ease: 'cubic-bezier(0, 0, 0.3, 1)', body: '0% { translate: 0 -35vh; filter: blur(14px) } 100% { translate: 0 0; filter: blur(0px) }' },
  },
  'cut-shake': {
    out: { name: 'motion-out-cut-shake', ease: 'linear', body: '0% { translate: 0 0; rotate: 0deg } 35% { translate: -1.4vw 0.8vh; rotate: -1.2deg } 70% { translate: 1.6vw -0.9vh; rotate: 1.4deg } 100% { translate: -1vw 0.6vh; rotate: -1deg }' },
    in: { name: 'motion-in-cut-shake', ease: 'ease-out', body: '0% { translate: 1.5vw -0.8vh; rotate: 1.3deg } 45% { translate: -1vw 0.5vh; rotate: -0.8deg } 75% { translate: 0.4vw -0.3vh; rotate: 0.3deg } 100% { translate: 0 0; rotate: 0deg }' },
  },
  'cut-spin': {
    out: { name: 'motion-out-cut-spin', ease: 'cubic-bezier(0.65, 0, 1, 1)', body: '0% { rotate: 0deg; scale: 1; filter: blur(0px) } 100% { rotate: 28deg; scale: 1.25; filter: blur(10px) }' },
    in: { name: 'motion-in-cut-spin', ease: 'cubic-bezier(0, 0, 0.35, 1)', body: '0% { rotate: -28deg; scale: 1.25; filter: blur(10px) } 100% { rotate: 0deg; scale: 1; filter: blur(0px) }' },
  },
  'cut-spin-back': {
    out: { name: 'motion-out-cut-spin-back', ease: 'cubic-bezier(0.65, 0, 1, 1)', body: '0% { rotate: 0deg; scale: 1; filter: blur(0px) } 100% { rotate: -28deg; scale: 1.25; filter: blur(10px) }' },
    in: { name: 'motion-in-cut-spin-back', ease: 'cubic-bezier(0, 0, 0.35, 1)', body: '0% { rotate: 28deg; scale: 1.25; filter: blur(10px) } 100% { rotate: 0deg; scale: 1; filter: blur(0px) }' },
  },
});

export const DIP_TRANSITIONS = Object.freeze(['dip-black', 'dip-white']);

/**
 * Overlapping move transitions (`move-*`):
 * Compiled via OpenFilm `transitions.ts` + `clip-presets.ts` (`withCutMove`) conventions:
 * incoming head clip gets `motion-cut-in-<slug>`, outgoing clip gets `motion-cut-out-<slug>` (when paired),
 * so OpenFilm Desktop `findTransitions()` and `foldHeads()` recognize them natively.
 */
export const MOVE_TRANSITIONS = Object.freeze({
  'move-push-left': {
    slug: 'push-left',
    in: { name: 'motion-cut-in-push-left', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 100vw 0 } 100% { translate: 0 0 }' },
    out: { name: 'motion-cut-out-push-left', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 0 0 } 100% { translate: -100vw 0 }' },
  },
  'move-push-right': {
    slug: 'push-right',
    in: { name: 'motion-cut-in-push-right', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: -100vw 0 } 100% { translate: 0 0 }' },
    out: { name: 'motion-cut-out-push-right', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 0 0 } 100% { translate: 100vw 0 }' },
  },
  'move-push-up': {
    slug: 'push-up',
    in: { name: 'motion-cut-in-push-up', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 0 100vh } 100% { translate: 0 0 }' },
    out: { name: 'motion-cut-out-push-up', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 0 0 } 100% { translate: 0 -100vh }' },
  },
  'move-push-down': {
    slug: 'push-down',
    in: { name: 'motion-cut-in-push-down', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 0 -100vh } 100% { translate: 0 0 }' },
    out: { name: 'motion-cut-out-push-down', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { translate: 0 0 } 100% { translate: 0 100vh }' },
  },
  'move-slide-left': {
    slug: 'slide-left',
    in: { name: 'motion-cut-in-slide-left', ease: 'cubic-bezier(0.22, 1, 0.36, 1)', body: '0% { translate: 100vw 0 } 100% { translate: 0 0 }' },
  },
  'move-slide-right': {
    slug: 'slide-right',
    in: { name: 'motion-cut-in-slide-right', ease: 'cubic-bezier(0.22, 1, 0.36, 1)', body: '0% { translate: -100vw 0 } 100% { translate: 0 0 }' },
  },
  'move-slide-up': {
    slug: 'slide-up',
    in: { name: 'motion-cut-in-slide-up', ease: 'cubic-bezier(0.22, 1, 0.36, 1)', body: '0% { translate: 0 100vh } 100% { translate: 0 0 }' },
  },
  'move-slide-down': {
    slug: 'slide-down',
    in: { name: 'motion-cut-in-slide-down', ease: 'cubic-bezier(0.22, 1, 0.36, 1)', body: '0% { translate: 0 -100vh } 100% { translate: 0 0 }' },
  },
  'move-wipe-left': {
    slug: 'wipe-left',
    in: { name: 'motion-cut-in-wipe-left', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { clip-path: inset(0 0 0 100%) } 100% { clip-path: inset(0 0 0 0) }' },
  },
  'move-wipe-right': {
    slug: 'wipe-right',
    in: { name: 'motion-cut-in-wipe-right', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { clip-path: inset(0 100% 0 0) } 100% { clip-path: inset(0 0 0 0) }' },
  },
  'move-wipe-up': {
    slug: 'wipe-up',
    in: { name: 'motion-cut-in-wipe-up', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { clip-path: inset(100% 0 0 0) } 100% { clip-path: inset(0 0 0 0) }' },
  },
  'move-wipe-down': {
    slug: 'wipe-down',
    in: { name: 'motion-cut-in-wipe-down', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { clip-path: inset(0 0 100% 0) } 100% { clip-path: inset(0 0 0 0) }' },
  },
  'move-zoom-in': {
    slug: 'zoom-in',
    in: { name: 'motion-cut-in-zoom-in', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 0.72; opacity: 0; filter: blur(6px) } 100% { scale: 1; opacity: 1; filter: blur(0px) }' },
    out: { name: 'motion-cut-out-zoom-in', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 1; filter: blur(0px) } 100% { scale: 1.35; filter: blur(6px) }' },
  },
  'move-zoom-out': {
    slug: 'zoom-out',
    in: { name: 'motion-cut-in-zoom-out', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 1.35; opacity: 0; filter: blur(6px) } 100% { scale: 1; opacity: 1; filter: blur(0px) }' },
    out: { name: 'motion-cut-out-zoom-out', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 1; filter: blur(0px) } 100% { scale: 0.72; filter: blur(6px) }' },
  },
  'move-blur-dissolve': {
    slug: 'blur-dissolve',
    in: { name: 'motion-cut-in-blur-dissolve', ease: 'ease-in-out', body: '0% { opacity: 0; filter: blur(16px) } 50% { opacity: 0.65; filter: blur(12px) } 100% { opacity: 1; filter: blur(0px) }' },
    out: { name: 'motion-cut-out-blur-dissolve', ease: 'ease-in-out', body: '0% { filter: blur(0px) } 100% { filter: blur(16px) }' },
  },
  'move-flash-dissolve': {
    slug: 'flash-dissolve',
    in: { name: 'motion-cut-in-flash-dissolve', ease: 'ease-in-out', body: '0% { opacity: 0; filter: brightness(2.5) } 40% { opacity: 1; filter: brightness(2.2) } 100% { opacity: 1; filter: brightness(1) }' },
    out: { name: 'motion-cut-out-flash-dissolve', ease: 'ease-in-out', body: '0% { filter: brightness(1) } 100% { filter: brightness(2.5) }' },
  },
  'move-iris': {
    slug: 'iris',
    in: { name: 'motion-cut-in-iris', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { clip-path: circle(0% at 50% 50%) } 100% { clip-path: circle(75% at 50% 50%) }' },
  },
  'move-split-open': {
    slug: 'split-open',
    in: { name: 'motion-cut-in-split-open', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { clip-path: inset(0 50% 0 50%) } 100% { clip-path: inset(0 0 0 0) }' },
  },
  'move-flip': {
    slug: 'flip',
    in: { name: 'motion-cut-in-flip', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 0.01 1; opacity: 0 } 50% { scale: 0.01 1; opacity: 1 } 100% { scale: 1 1; opacity: 1 }' },
    out: { name: 'motion-cut-out-flip', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 1 1; opacity: 1 } 50% { scale: 0.01 1; opacity: 0 } 100% { scale: 0.01 1; opacity: 0 }' },
  },
  'move-squeeze': {
    slug: 'squeeze',
    in: { name: 'motion-cut-in-squeeze', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 0.01 1; translate: 50vw 0 } 100% { scale: 1 1; translate: 0 0 }' },
    out: { name: 'motion-cut-out-squeeze', ease: 'cubic-bezier(0.4, 0, 0.2, 1)', body: '0% { scale: 1 1; translate: 0 0 } 100% { scale: 0.01 1; translate: -50vw 0 }' },
  },
});

export const OVERLAP_TRANSITIONS = Object.freeze([
  'dissolve', 'crossfade', ...Object.keys(MOVE_TRANSITIONS),
]);

export const ALL_TRANSITIONS = Object.freeze([
  ...Object.keys(CUT_TRANSITIONS),
  ...DIP_TRANSITIONS,
  ...OVERLAP_TRANSITIONS,
]);

/** Intuitive shorthand aliases mapped to canonical OpenFilm 0.5.8 transition names. */
export const TRANSITION_ALIASES = Object.freeze({
  fade: 'dissolve',
  'fade-black': 'dip-black',
  'fade-to-black': 'dip-black',
  'dip-to-black': 'dip-black',
  flash: 'dip-white',
  'flash-white': 'dip-white',
  'fade-white': 'dip-white',
  'fade-to-white': 'dip-white',
  'dip-to-white': 'dip-white',
  'push-left': 'move-push-left',
  'push-right': 'move-push-right',
  'push-up': 'move-push-up',
  'push-down': 'move-push-down',
  'slide-left': 'move-slide-left',
  'slide-right': 'move-slide-right',
  'slide-up': 'move-slide-up',
  'slide-down': 'move-slide-down',
  'wipe-left': 'move-wipe-left',
  'wipe-right': 'move-wipe-right',
  'wipe-up': 'move-wipe-up',
  'wipe-down': 'move-wipe-down',
  'zoom-in': 'move-zoom-in',
  'zoom-out': 'move-zoom-out',
  'zoom-through': 'cut-zoom-through',
  'pull-back': 'cut-pull-back',
  'flash-zoom': 'cut-flash-zoom',
  'whip-left': 'cut-whip-left',
  'whip-right': 'cut-whip-right',
  'whip-up': 'cut-whip-up',
  'whip-down': 'cut-whip-down',
  blur: 'cut-blur',
  'blur-dissolve': 'move-blur-dissolve',
  'flash-dissolve': 'move-flash-dissolve',
  shake: 'cut-shake',
  spin: 'cut-spin',
  'spin-back': 'cut-spin-back',
  iris: 'move-iris',
  'split-open': 'move-split-open',
  flip: 'move-flip',
  squeeze: 'move-squeeze',
});

/**
 * Resolve a transition type (canonical name or alias) into its normalized descriptor.
 * Returns null if not in the whitelist.
 * @param {unknown} raw
 */
export function resolveTransition(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  const canonical = Object.hasOwn(TRANSITION_ALIASES, key)
    ? TRANSITION_ALIASES[/** @type {keyof typeof TRANSITION_ALIASES} */ (key)]
    : key;
  if (Object.hasOwn(CUT_TRANSITIONS, canonical)) {
    return {
      type: canonical,
      category: /** @type {const} */ ('cut'),
      preset: CUT_TRANSITIONS[/** @type {keyof typeof CUT_TRANSITIONS} */ (canonical)],
    };
  }
  if (canonical === 'dip-black' || canonical === 'dip-white') {
    return { type: canonical, category: /** @type {const} */ ('dip') };
  }
  if (canonical === 'dissolve' || canonical === 'crossfade') {
    return { type: canonical, category: /** @type {const} */ ('overlap'), kind: canonical };
  }
  if (Object.hasOwn(MOVE_TRANSITIONS, canonical)) {
    return {
      type: canonical,
      category: /** @type {const} */ ('overlap'),
      kind: /** @type {const} */ ('move'),
      move: MOVE_TRANSITIONS[/** @type {keyof typeof MOVE_TRANSITIONS} */ (canonical)],
    };
  }
  return null;
}

/**
 * Compact, LLM-friendly capability manifesto exposed by `get_project_summary`.
 * @param {{ openfilmVersion?: string | null, hasTextAsset?: boolean, hasWhiteTransition?: boolean, hasAudioLibrary?: boolean, audioCatalogCounts?: { sfx: number, music: number, license: string } | null }} [opts]
 */
export function capabilitiesOf({ openfilmVersion, hasTextAsset = true, hasWhiteTransition = true, hasAudioLibrary = false, audioCatalogCounts = null } = {}) {
  return {
    protocolVersion: 1,
    ...(openfilmVersion ? { openfilmVersion } : {}),
    ops: {
      insert: ['op', 'clip', 'from', 'at', 'track', 'newTrack', 'after'],
      move: ['op', 'clip', 'at', 'track', 'newTrack'],
      remove: ['op', 'clip'],
      split: ['op', 'clip', 'at', 'restId'],
      props: ['op', 'edits'],
      set: ['op', 'clip', 'field', 'value'],
      track: ['op', 'track', 'field', 'value'],
      stage: ['op', 'w', 'h'],
      reorder: ['op', 'from', 'to'],
      clear: ['op'],
      transition: [...TRANSITION_FIELDS],
      text: [...TEXT_FIELDS],
      page: [...PAGE_FIELDS],
      ...(hasAudioLibrary ? { sfx: [...SFX_FIELDS], library: [...LIBRARY_FIELDS] } : {}),
    },
    clipFields: [...CLIP_FIELDS],
    propNames: [...PROP_NAMES],
    setFields: [...SET_FIELDS],
    trackFields: [...TRACK_FIELDS],
    volumeKeysNote: '[[sourceSec, volume, ease?], ...], timestamps use source seconds (not timeline seconds)',
    fit: [...FIT_MODES],
    codePages: {
      supported: true,
      op: 'page',
      readFrom: 'get_project_summary.codeFiles & get_timeline.codeFiles',
      directories: [...CODE_DIRS],
      pageExtensions: ['.html', '.htm'],
      companionExtensions: ['.js', '.mjs', '.css', '.svg', '.json'],
      maxBytesPerFile: CODE_FILE_MAX_BYTES,
      protocol: 'window.film = { frame(t, how) { /* draw deterministic frame at t seconds */ }, duration?, ready?, width?, height? }',
      compositingStyles: [
        'mix-blend-mode: screen | plus-lighter | overlay | multiply | lighten | soft-light',
        'backdrop-filter: blur(...) brightness(...) contrast(...) saturate(...)',
        'filter: blur(...) brightness(...) drop-shadow(...)',
        'opacity',
        'clip-path',
        'mask / -webkit-mask-image',
      ],
      notes: [
        'HTML/Web/DOM/SVG/Canvas 2D/WebGL (preserveDrawingBuffer: true) motion graphics are first-class OpenFilm page clips.',
        'Set transparent stage background (html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; }) when overlaying above video tracks.',
        'frame(t) must be a pure deterministic function of t (seconds); OpenFilm freezes performance.now(), Date, CSS animations, and Math.random at t.',
        'Keep code 100% offline/self-contained (no external http/https CDN URLs); split reusable JS/CSS/SVG into shared/ if needed.',
        'Author or update the file with { op: \'page\', path: \'scenes/opening.html\', html: \'<!doctype html>...\' }, then mount it onto the timeline with { op: \'insert\', clip: { id: \'mg1\', src: \'scenes/opening.html\', time: [0, 3], style: \'mix-blend-mode: screen\' }, at: 0, newTrack: 0 }.',
      ],
    },
    transitions: {
      cut: Object.keys(CUT_TRANSITIONS),
      dip: [...DIP_TRANSITIONS],
      overlap: [...OVERLAP_TRANSITIONS],
      aliases: {
        'push-left': 'move-push-left',
        'push-right': 'move-push-right',
        'zoom-in': 'move-zoom-in',
        'zoom-out': 'move-zoom-out',
        'zoom-through': 'cut-zoom-through',
        'whip-left': 'cut-whip-left',
        flash: 'dip-white',
        'fade-black': 'dip-black',
      },
      defaultDuration: TRANSITION_DEFAULT_DURATION,
      minDuration: TRANSITION_MIN_DURATION,
      maxDuration: TRANSITION_MAX_DURATION,
      rippleDefault: true,
      nonRippleNote: 'ripple:false keeps downstream beats intact but requires sufficient source handle on the incoming clip (otherwise use cut-* or ripple:true)',
      hasWhiteTransition: Boolean(hasWhiteTransition),
    },
    text: {
      supported: Boolean(hasTextAsset),
      positions: [...TEXT_POSITIONS],
      fonts: [...TEXT_FONTS],
      align: [...TEXT_ALIGN],
      in: [...TEXT_IN],
      loop: [...TEXT_LOOP],
      out: [...TEXT_OUT],
      defaultTrack: 'top (newTrack: 0)',
      durationRange: [0.05, 600],
      sizeRange: [12, 400],
    },
    audioLibrary: {
      supported: Boolean(hasAudioLibrary),
      catalogCounts: audioCatalogCounts ?? { sfx: 5792, music: 1239, license: 'CC0-1.0' },
      ops: ['sfx', 'library'],
      sfxPresets: [...BUILTIN_SFX_PRESETS],
      musicPresets: [...BUILTIN_MUSIC_PRESETS],
      notes: [
        'OpenFilm ships 5,792 CC0 sound effects (sound/*) and 1,239 CC0 music beds (music/*) searchable in Chinese or English.',
        'Browse or search any built-in SFX/BGM IDs via validate_plan with search-only ops: [{ op: \'library\', id: \'q1\', kind: \'sfx\', query: \'whoosh transition\' }] — returns libraryMatches with the top match plus up to 8 candidate cids and exact dur without modifying the timeline.',
        'One-step SFX placement: { op: \'sfx\', id: \'sfx1\', cid: \'sound/whoosh\', at: 1.6, volume: 0.65, newTrack: 2 } or keyword match { op: \'sfx\', id: \'sfx2\', query: \'cinematic impact boom\', at: 4.0, duration: 1.8, volume: 0.8, track: 2 }.',
        'Built-in BGM or multi-clip library audio: declare { op: \'library\', id: \'bgm_city\', kind: \'music\', query: \'cinematic electronic ambient\', sec: 20 } (or cid: \'music/city-run\'), then mount with { op: \'insert\', clip: { id: \'bgm1\', src: \'bgm_city\', time: [0, 18], volume: 0.35, fade: [0.5, 1.5] }, at: 0, newTrack: 3 }.',
        'You can also pass any verified cid (\'sound/...\' or \'music/...\') directly in insert.clip.src; submit_plan automatically downloads/imports the verified audio into assets/ of the project copy.',
      ],
    },
  };
}
