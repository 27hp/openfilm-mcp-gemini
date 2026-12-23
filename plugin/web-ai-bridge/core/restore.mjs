// @ts-check
/**
 * Putting the film back as it was before a plan was applied, as one edit of OpenFilm's own operations (so it is
 * written, merged, shown and kept in the version history like any other): every clip there is now taken away, then
 * every track of the film before put back in its place with its clips, flags and attributes, its caption tracks moved
 * back where they were, the film's keyframes and stage as they were.
 *
 * Within one edit OpenFilm names tracks as the operations before left them and drops empty tracks only at its end
 * (ops.mjs applyOps), which is what lets the tracks be laid down again in order.
 */

/** @param {any} v */
const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * The ops that turn `current` back into `before`.
 * @param {any} before the film as it was @param {any} current the film as it is now
 * @returns {any[]}
 */
export function restoreOps(before, current) {
  /** @type {any[]} */
  const ops = [];
  const now = clone(current ?? { tracks: [] });
  const was = clone(before ?? { tracks: [] });
  for (const t of now.tracks ?? []) for (const c of t.clips ?? []) ops.push({ op: 'remove', clip: c.id });
  /* the working list of tracks, as OpenFilm will have it while the edit runs: every clip track empty, caption tracks kept */
  /** @type {any[]} */
  const work = (now.tracks ?? []).map((/** @type {any} */ t) => (t.captions ? { cap: t.captions.src } : { empty: true }));
  (was.tracks ?? []).forEach((/** @type {any} */ t, /** @type {number} */ i) => {
    if (t.captions) {
      const j = work.findIndex((w, k) => k >= i && w.cap === t.captions.src);
      if (j < 0) {
        ops.push({ op: 'captions', at: i, captions: t.captions });
        work.splice(i, 0, { cap: t.captions.src });
      } else if (j !== i) {
        ops.push({ op: 'reorder', from: j, to: i });
        const [moved] = work.splice(j, 1);
        work.splice(i, 0, moved);
      }
      return;
    }
    const clips = t.clips ?? [];
    if (!clips.length) return;
    clips.forEach((/** @type {any} */ c, /** @type {number} */ k) => {
      ops.push(k === 0
        ? { op: 'insert', clip: c, newTrack: i, ...(t.attrs ? { newTrackAttrs: t.attrs } : {}) }
        : { op: 'insert', clip: c, track: i });
    });
    work.splice(i, 0, { track: true });
  });
  (was.tracks ?? []).forEach((/** @type {any} */ t, /** @type {number} */ i) => {
    for (const field of ['locked', 'hidden', 'muted']) ops.push({ op: 'track', track: i, field, value: Boolean(t[field]) });
  });
  /* the film's own keyframes as they were (a clip taken away takes its own with it; put back, it needs them again) */
  const names = new Set([...Object.keys(was.keyframes ?? {}), ...Object.keys(now.keyframes ?? {})]);
  if (names.size) ops.push({ op: 'keyframes', set: Object.fromEntries([...names].map((n) => [n, was.keyframes?.[n] ?? null])) });
  if (was.stage && (was.stage.w !== now.stage?.w || was.stage.h !== now.stage?.h)) ops.push({ op: 'stage', w: was.stage.w, h: was.stage.h });
  return ops;
}
