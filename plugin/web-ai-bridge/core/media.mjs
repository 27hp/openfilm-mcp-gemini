// @ts-check
/**
 * Small pure helpers shared by the bridge's modules: what a clip's file is, how long a clip plays, stable asset ids.
 * The rules mirror OpenFilm 0.5.7's own (src/media-kind.mjs clipKind, plugins/film/lib/film-doc.mjs kindOf / clipSpeed),
 * copied rather than imported because a plugin's page module may only import Studio's public names.
 */

const STILL = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'svg']);
const SOUND = new Set(['mp3', 'm4a', 'qta', 'wav', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'aifc', 'caf', 'weba']);
const VIDEO = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'ogv']);

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 100;
/** OpenFilm lets a media out point exceed the probed duration by 50 ms of source time (SPEC §1). */
export const END_TOLERANCE = 0.05;

/** Keep film sources URL-shaped on every host. Query strings belong to a page URL and are not Windows path syntax. */
export function normalizeFilmSrc(src) {
  return typeof src === 'string' ? src.replace(/\\/g, '/') : src;
}

/** The file portion is what OpenFilm uses to determine the media kind. */
function srcFilePart(src) {
  return normalizeFilmSrc(src).split(/[?#]/, 1)[0];
}

/** 'page' | 'video' | 'still' | 'sound' | null, from the file name (OpenFilm's clipKind). @param {unknown} src */
export function fileKind(src) {
  if (typeof src !== 'string') return null;
  const normalized = normalizeFilmSrc(src);
  // A literal # may be part of a local filename. Prefer the conventional
  // URL fragment interpretation when the path before # already has a media
  // extension, then fall back to the full filename for paths such as
  // `assets/北京 #夜景#航拍.mp4`.
  const candidates = [srcFilePart(normalized), normalized.split('?', 1)[0]];
  for (const file of candidates) {
    if (/\.html?$/i.test(file)) return 'page';
    const ext = /\.([a-z0-9]+)(?:$|#)/i.exec(file)?.[1]?.toLowerCase();
    if (!ext) continue;
    if (STILL.has(ext)) return 'still';
    if (VIDEO.has(ext)) return 'video';
    if (SOUND.has(ext)) return 'sound';
  }
  return null;
}

/** A clip's kind: its file's, but a video's sound alone (`sound: true`) is a sound (film-doc kindOf). @param {any} clip */
export function clipKind(clip) {
  const k = fileKind(clip?.src);
  return clip?.sound === true && k === 'video' ? 'sound' : k;
}

/** The playback rate OpenFilm uses for a clip (stills always 1). @param {any} clip */
export function clipSpeed(clip) {
  if (clipKind(clip) === 'still') return 1;
  const v = clip?.speed;
  return typeof v === 'number' && Number.isFinite(v) && v >= SPEED_MIN && v <= SPEED_MAX ? v : 1;
}

/**
 * How long a clip lasts on the film, seconds, or null when it cannot be known (no end and no probed duration).
 * @param {any} clip @param {number | undefined} sourceDur the file's probed duration, seconds
 */
export function clipLength(clip, sourceDur) {
  const time = Array.isArray(clip?.time) ? clip.time : [];
  const start = Number(time[0] ?? 0);
  let end = time.length === 2 ? Number(time[1]) : undefined;
  if (end === undefined) {
    const kind = clipKind(clip);
    if ((kind === 'video' || kind === 'sound' || kind === 'page') && typeof sourceDur === 'number') end = sourceDur;
  }
  if (end === undefined || !Number.isFinite(end) || !Number.isFinite(start)) return null;
  return round((end - start) / clipSpeed(clip));
}

/** Seconds to the millisecond, as OpenFilm writes them. @param {number} s */
export const round = (s) => Math.round(s * 1000) / 1000;

/** A stable short id for a project file, the same for the same path in every copy (FNV-1a, base 36). @param {string} path */
export function assetId(path) {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'm' + h.toString(36).padStart(7, '0').slice(-6);
}

/** A clip id an edit may give: an HTML id OpenFilm accepts and a plan can carry. @param {unknown} id */
export const isClipId = (id) => typeof id === 'string' && /^[A-Za-z][\w-]{0,63}$/.test(id);

/**
 * A new clip id from a file name, not among `used` (OpenFilm's clipIdFor, kept to ASCII so ids survive any chat).
 * @param {string} src @param {Set<string>} used
 */
export function newClipId(src, used) {
  const base = (src.split(/[/\\]/).pop() ?? '').replace(/\.[A-Za-z0-9]+$/, '');
  let stem = base.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_\d]+|-+$/g, '').slice(0, 40);
  if (!stem) stem = 'clip';
  if (!used.has(stem)) return stem;
  let n = 2;
  while (used.has(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
}

/** Every clip id of a film. @param {any} film */
export const clipIds = (film) => new Set((film?.tracks ?? []).flatMap((t) => (t.clips ?? []).map((c) => c.id)));

/** Where a clip is: its track index and the clip, or null. @param {any} film @param {string} id */
export function findClip(film, id) {
  const tracks = film?.tracks ?? [];
  for (let t = 0; t < tracks.length; t++) {
    const clip = (tracks[t].clips ?? []).find((c) => c.id === id);
    if (clip) return { t, clip };
  }
  return null;
}

/** A clip's fades [in, out] from its own overrides entry (the one without `at`), or null. @param {any} clip */
export function clipFade(clip) {
  const own = Array.isArray(clip?.overrides) ? clip.overrides.find((o) => o && typeof o === 'object' && o.at === undefined) : null;
  return Array.isArray(own?.fade) ? own.fade : null;
}

/** A clip's volume keyframes from its own overrides entry (the one without `at`), or null. @param {any} clip */
export function clipVolumeKeys(clip) {
  const own = Array.isArray(clip?.overrides) ? clip.overrides.find((o) => o && typeof o === 'object' && o.at === undefined) : null;
  return Array.isArray(own?.volume) && own.volume.length ? own.volume : null;
}

/** A track's kind as Studio shows it: the one kind its clips share, else video. @param {any} track */
export function trackKind(track) {
  if (track?.captions) return 'captions';
  const kinds = new Set((track?.clips ?? []).map((c) => { const k = clipKind(c); return k === 'page' ? 'mg' : k === 'sound' ? 'audio' : k === 'still' ? 'video' : 'video'; }));
  return kinds.size === 1 ? [...kinds][0] : kinds.size ? 'mixed' : 'empty';
}

/** Stable JSON (keys sorted), for comparing clips. @param {unknown} v @returns {string} */
export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(/** @type {any} */ (v)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
