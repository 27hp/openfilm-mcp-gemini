// @ts-check
/**
 * The bridge's work, apart from any interface: the project copied as text, a pasted plan checked, applied and taken
 * back. The page (ui.js) gives it Studio's own functions; a test gives it a film kept in memory with OpenFilm's own
 * `applyOps`; a later entry (an MCP tool) could give it the same.
 *
 *   filmOf(projectId)  → { read(): { text, rev, value, problems, missing }, write(ops, rev): { rev, value, rebased } }
 *                        (@openfilm/film/page filmOf, Studio's route POST /api/plugins/film/projects/<id>/edit)
 *   filesOf(projectId) → the project's files (openfilm/studio project(id).get().files)
 *   storage            → a Storage (localStorage): the last apply of each project, to take it back
 */
import { contextText, assetsOf, snapshotOf } from './context.mjs';
import { readPlan, PlanError } from './plan.mjs';
import { compilePlan, planHash } from './compile.mjs';
import { restoreOps } from './restore.mjs';

const KEY = 'openfilm.webAiBridge.v1.';
const EMPTY = () => ({ stage: { w: 1920, h: 1080 }, tracks: [] });

/** @typedef {{ before: any, beforeRev: string, afterRev: string, at: number, summary: string, stats: any }} Snapshot */

/**
 * @param {{ filmOf: (id: string) => any, filesOf: (id: string) => readonly any[], nameOf?: (id: string) => string | undefined,
 *   fpsOf?: (id: string) => number | undefined, applyOps: (film: any, ops: any[]) => any, storage?: Storage | null }} deps
 */
export function createBridge({ filmOf, filesOf, nameOf = () => undefined, fpsOf = () => undefined, applyOps, storage = null }) {
  const memory = new Map();
  /** projects whose latest save did not fit storage: memory keeps their whole record (the last apply included) */
  const unsaved = new Set();
  /* storage is read every time so another window of the same project is seen; memory is the fallback when storage is
     blocked, unreadable, or too small for a long film */
  const load = (/** @type {string} */ id) => {
    if (storage && !unsaved.has(id)) {
      try {
        const raw = storage.getItem(KEY + id);
        if (raw != null) { const data = JSON.parse(raw); memory.set(id, data); return data; }
      } catch { /* blocked or broken: use memory */ }
    }
    return memory.get(id) ?? {};
  };
  const save = (/** @type {string} */ id, /** @type {any} */ data) => {
    memory.set(id, data);
    if (!storage) return;
    try { storage.setItem(KEY + id, JSON.stringify(data)); unsaved.delete(id); }
    catch {
      unsaved.add(id);
      try { storage.setItem(KEY + id, JSON.stringify({ ...data, last: null })); } catch { /* memory keeps it this session */ }
    }
  };

  /** The film as read now: its value (an empty one while the project has none yet) and revision; why not, when it does not read. */
  async function current(/** @type {string} */ id) {
    const read = await filmOf(id).read();
    if (read.value) return { value: read.value, rev: read.rev, missing: false };
    if (read.missing) return { value: EMPTY(), rev: read.rev, missing: true };
    throw new PlanError(`时间线文件 film.html 当前无法读取（${(read.problems ?? [])[0] ?? '格式错误'}）。请等它恢复正常后再试。`);
  }

  return {
    /** The text to give the AI, and what it holds. */
    async copy(/** @type {string} */ id, { short = false } = {}) {
      const film = await current(id);
      const input = { projectId: id, name: nameOf(id), rev: film.rev, film: film.missing ? null : film.value, files: filesOf(id), fps: fpsOf(id) };
      const snap = snapshotOf(input);
      return { text: contextText(input, { short }), assets: snap.assets.length, clips: snap.tracks.reduce((n, t) => n + (t.clips?.length ?? 0), 0), rev: film.rev };
    },

    /**
     * A pasted text read and checked against the film as it is now. `ready`: it can be applied (`stale`: the film
     * changed since the snapshot it was made from; `duplicate`: this very plan was applied here before).
     */
    async prepare(/** @type {string} */ id, /** @type {string} */ text) {
      const { plan } = readPlan(text);
      const film = await current(id);
      const result = compilePlan(plan, { projectId: id, rev: film.rev, film: film.missing ? null : film.value, assets: assetsOf(filesOf(id)), applyOps });
      const hash = planHash(plan);
      /* applied here before, and the film has moved on from the revision it was made for (one put back to that
         revision, by an undo, may take it again) */
      const duplicate = (load(id).applied ?? []).includes(hash) && film.rev !== String(plan.rev ?? '');
      return { plan, hash, film, result, duplicate, summary: typeof plan.summary === 'string' ? plan.summary.slice(0, 200) : '' };
    },

    /**
     * Write a prepared plan: each of its steps against the revision the last left; on a step refused after the first,
     * the steps written are taken back. Keeps the film as it was, to undo.
     * @param {string} id @param {Awaited<ReturnType<ReturnType<typeof createBridge>['prepare']>>} prepared
     */
    async apply(id, prepared) {
      const { result, film, hash } = prepared;
      if (!result.ok) throw new PlanError(result.errors.join('\n'));
      const writer = filmOf(id);
      let rev = film.rev;
      let rebased = false;
      for (let k = 0; k < result.batches.length; k++) {
        try {
          const done = await writer.write(result.batches[k], rev);
          rev = done.rev;
          if (done.rebased) {
            rebased = true;
            // Concurrent edits were merged by OpenFilm; never run remaining batches
            // against a diverged timeline or overwrite the undo snapshot with a stale `before`.
            break;
          }
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          if (k > 0) {
            try {
              const now = await current(id);
              if (rebased || now.rev !== rev) throw new PlanError('时间线已有并发修改，已保留当前版本。');
              await writer.write(restoreOps(film.value, now.value), now.rev);
            } catch (e2) { throw new PlanError(`写入第 ${k + 1} 步时失败：${why}；自动恢复也失败了：${e2 instanceof Error ? e2.message : e2}。请用顶栏的「版本历史」恢复。`); }
            throw new PlanError(`写入第 ${k + 1} 步时失败：${why}。已自动恢复到应用之前。`);
          }
          throw new PlanError(`OpenFilm 拒绝了这次修改：${why}${/changed|conflict|409/i.test(why) ? '（时间线刚刚被改动过，请重新复制工程给 AI）' : ''}`);
        }
      }
      const data = load(id);
      const applied = [...(data.applied ?? []).filter((/** @type {string} */ h) => h !== hash), hash].slice(-30);
      if (rebased) {
        save(id, { ...data, applied, last: null });
        return { rev, rebased: true, stats: result.stats, warnings: result.warnings };
      }
      /** @type {Snapshot} */
      const last = { before: film.value, beforeRev: film.rev, afterRev: rev, at: Date.now(), summary: prepared.summary, stats: result.stats };
      save(id, { ...data, applied, last });
      return { rev, rebased, stats: result.stats, warnings: result.warnings };
    },

    /** The last apply here, to undo (null: none kept). @param {string} id @returns {Snapshot | null} */
    last(id) { return load(id).last ?? null; },

    /** Read the revision the user is about to confirm. @param {string} id */
    async revision(id) { return (await current(id)).rev; },

    /** The film put back as it was before the last apply. @param {string} id */
    async undo(id, { expectedRev, expectedLast } = {}) {
      const data = load(id);
      const last = data.last;
      if (!last) throw new PlanError('没有可以撤销的 AI 修改。');
      const now = await current(id);
      if (now.rev !== (expectedRev ?? last.afterRev) || (expectedLast && (last.afterRev !== expectedLast.afterRev || last.at !== expectedLast.at))) {
        throw new PlanError('时间线或撤销记录刚刚有变化，请重新确认撤销。');
      }
      const ops = restoreOps(last.before, now.value);
      if (ops.length) await filmOf(id).write(ops, now.rev);
      save(id, { ...data, last: null });
      return { restoredTo: last.beforeRev };
    },
  };
}

export { PlanError };
