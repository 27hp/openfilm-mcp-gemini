// @ts-check
/**
 * The project as the web AI is given it: a compact JSON snapshot (what it needs to cut, nothing private) after the
 * instructions. No absolute paths, no addresses with tokens, no keys: files by their project-relative path and a
 * stable short id, clips by their own id.
 */
import { SPEC, SPEC_SHORT } from './spec.mjs';
import { assetId, clipFade, clipKind, clipLength, clipVolumeKeys, round, trackKind } from './media.mjs';
import { BUILTIN_TEXT_SRC, BUILTIN_WHITE_SRC } from './capabilities.mjs';

export const CONTEXT_MARK = 'openfilm_context';
const MAX_ASSETS = 400;

/**
 * The files the AI may cut with: media and pages, each with a stable id.
 * @param {readonly any[]} files `project(id).get().files` (Studio's WorkspaceResource)
 */
export function assetsOf(files) {
  const kinds = { video: 'video', image: 'image', audio: 'audio', mg: 'page' };
  /** @type {{ id: string, path: string, name?: string, kind: string, dur?: number, w?: number, h?: number, fps?: number }[]} */
  const out = [];
  for (const f of files ?? []) {
    if (!f || typeof f.path !== 'string' || !(f.kind in kinds)) continue;
    if (/^(?:saved|transitions)\//.test(f.path) || f.bundle) continue;
    /** @type {any} */
    const a = { id: assetId(f.path), path: f.path, kind: /** @type {any} */ (kinds)[f.kind] };
    if (typeof f.name === 'string' && f.name !== f.path.split('/').pop()) a.name = f.name;
    if (Number.isFinite(f.durationMs) && f.durationMs > 0 && !f.endless) a.dur = round(f.durationMs / 1000);
    if (Number.isFinite(f.w) && Number.isFinite(f.h)) { a.w = f.w; a.h = f.h; }
    if (f.kind === 'video' && Number.isFinite(f.audioMs)) a.audioSeconds = round(f.audioMs / 1000);
    if (Number.isFinite(f.fps)) a.fps = Math.round(f.fps * 100) / 100;
    out.push(a);
  }
  out.sort((x, y) => x.path.localeCompare(y.path));
  return out;
}

/**
 * The snapshot: project, revision, stage, assets, tracks with their clips.
 * @param {{ projectId: string, name?: string, rev: string, film: any, files: readonly any[], fps?: number }} input
 */
export function snapshotOf({ projectId, name, rev, film, files, fps }) {
  const assets = assetsOf(files);
  const byPath = new Map(assets.map((a) => [a.path, a]));
  const value = film ?? { stage: { w: 1920, h: 1080 }, tracks: [] };
  let end = 0;
  const tracks = (value.tracks ?? []).map((/** @type {any} */ track, /** @type {number} */ i) => {
    /** @type {any} */
    const t = { i, kind: trackKind(track) };
    if (track.locked) t.locked = true;
    if (track.hidden) t.hidden = true;
    if (track.muted) t.muted = true;
    if (track.captions) { t.captions = track.captions.src; return t; }
    t.clips = (track.clips ?? []).map((/** @type {any} */ c) => {
      const asset = byPath.get(c.src);
      const len = clipLength(c, asset?.dur);
      const isText = c.src === BUILTIN_TEXT_SRC;
      const isTransition = c.src === BUILTIN_WHITE_SRC;
      const kind = isText ? 'text' : isTransition ? 'transition' : clipKind(c);
      /** @type {any} */
      const o = { id: c.id, src: asset ? asset.id : c.src, kind, at: c.at ?? 0 };
      if (isText) o.isText = true;
      if (isTransition) o.isTransition = true;
      if (Array.isArray(c.time)) o.time = c.time;
      if (len != null) { o.len = len; end = Math.max(end, (c.at ?? 0) + len); }
      if (c.speed != null && c.speed !== 1) o.speed = c.speed;
      if (c.volume != null && c.volume !== 1) o.volume = c.volume;
      if (c.sound) o.sound = true;
      if (c.reverse) o.reverse = true;
      if (c.disabled) o.disabled = true;
      const fade = clipFade(c);
      if (fade) o.fade = fade;
      const volumeKeys = clipVolumeKeys(c);
      if (volumeKeys) o.volumeKeys = volumeKeys;
      if (c.box) o.box = c.box;
      if (c.style) o.styled = true;
      if (c.attrs?.['data-name']) o.name = c.attrs['data-name'];
      return o;
    });
    return t;
  });
  /** @type {any} */
  const snap = { [CONTEXT_MARK]: 1, project: projectId, ...(name ? { name } : {}), rev, stage: value.stage ?? { w: 1920, h: 1080 } };
  if (fps) snap.fps = fps;
  snap.duration = round(end);
  snap.assets = assets.slice(0, MAX_ASSETS);
  if (assets.length > MAX_ASSETS) snap.assetsOmitted = assets.length - MAX_ASSETS;
  snap.tracks = tracks;
  return snap;
}

/**
 * The text put on the clipboard: the instructions, then the snapshot in a code block. `short`: the instructions in a
 * line, for a chat that has them already.
 * @param {Parameters<typeof snapshotOf>[0]} input @param {{ short?: boolean }} [options]
 */
export function contextText(input, { short = false } = {}) {
  const snap = snapshotOf(input);
  const head = short ? SPEC_SHORT : SPEC;
  const empty = !snap.tracks.length ? '\n（当前时间线为空，这是首次剪辑。）' : '';
  return `${head}\n\n## 当前工程快照${empty}\n\`\`\`json\n${JSON.stringify(snap)}\n\`\`\`\n\n## 我的剪辑要求\n（请在这里写下你的要求，或直接在下一条消息中说明）\n`;
}
