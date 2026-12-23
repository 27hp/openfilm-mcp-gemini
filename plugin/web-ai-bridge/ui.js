// Web AI Bridge: clipboard editing and a local handoff to OpenFilm Desktop.
// Loaded by Studio because plugin.json says `"extends": ["cut"]` (plugins/README.md "Adding to Cut"): Studio imports
// this module while the plugin is on and Cut is in the page, and calls `activate({ plugin })` once.
// Everything it reaches of OpenFilm is public: `openfilm/studio` (topBar, toast, project), `openfilm/workbench/cut`
// (cut.state / subscribe) and `@openfilm/film/page` (filmOf: film.html read and written by ops; applyOps: the very
// edit code Studio's server runs, to try a plan first).
import { pluginApi, project, toast, topBar } from 'openfilm/studio';
import { cut } from 'openfilm/workbench/cut';
import { applyOps, filmOf } from '@openfilm/film/page';
import { createBridge, PlanError } from './core/bridge.mjs';
import { stable } from './core/media.mjs';
import { BUILTIN_TEXT_SRC, BUILTIN_WHITE_SRC, WHITE_PAGE_HTML } from './core/capabilities.mjs';

const bridge = createBridge({
  filmOf,
  filesOf: (id) => project(id).get()?.files ?? [],
  nameOf: (id) => project(id).get()?.name,
  fpsOf: () => cut.state()?.fps,
  applyOps,
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
});

let owner = 'web-ai-bridge';
let busy = false;
let reviewUndoProject = null;
let stopProject = null;
let watched = null;

/* ── the top bar ─────────────────────────────────────────────────────────── */

function projectId() { return cut.state()?.projectId ?? null; }

function drawBar() {
  const id = projectId();
  const shown = id ? project(id).get()?.shown : null;
  if (!id || (shown && shown !== 'cut')) { topBar.set(owner, null); return; }
  topBar.set(owner, {
    tools: [
      { id: 'web-ai-copy', text: '复制工程给 AI', label: '把当前工程的素材和时间线复制到剪贴板，粘贴给网页版 Gemini', disabled: busy, onClick: () => void copyProject() },
      ...(reviewUndoProject === id && bridge.last(id) ? [{
        id: 'web-ai-review-undo', text: '撤销本次修改', label: '撤销本次修改',
        disabled: busy, onClick: () => void undoLast(id),
      }] : []),
      { id: 'web-ai-apply', text: '应用 AI 剪辑方案', label: '读取剪贴板中 AI 输出的剪辑方案，校验后自动剪辑', disabled: busy, onClick: () => void applyPlan() },
      { id: 'web-ai-desktop', text: '交给桌面版', label: '在 OpenFilm 桌面版继续编辑，临时联调工程会保存为独立副本', disabled: busy, onClick: () => void sendToDesktop() },
    ],
  });
}

function follow() {
  const id = projectId();
  if (id !== watched) {
    stopProject?.();
    watched = id;
    stopProject = id ? project(id).subscribe(drawBar) : null;
  }
  drawBar();
}

export function activate({ plugin }) {
  owner = plugin || owner;
  cut.subscribe(follow);
  follow();
}

/* ── clipboard ──────────────────────────────────────────────────────────── */

async function writeClipboard(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* below */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

async function readClipboard() {
  try { return await navigator.clipboard.readText(); } catch { return null; }
}

async function sendToDesktop() {
  const id = projectId();
  if (!id || busy || !navigator.userActivation.isActive) return;
  setBusy(true);
  const modal = document.createElement('dialog');
  modal.style.cssText = 'padding:18px 24px;border:1px solid #ffffff24;border-radius:12px;background:var(--bg-panel,#202024);color:var(--text,#e8e8ea);font:14px/1.5 system-ui;box-shadow:0 12px 42px #0005';
  modal.addEventListener('cancel', (event) => event.preventDefault());
  modal.addEventListener('keydown', (event) => event.stopPropagation());
  modal.textContent = '正在连接 OpenFilm 桌面版…';
  document.body.append(modal);
  let leave = false;
  try {
    modal.showModal();
    const rev = await bridge.revision(id);
    if (projectId() !== id) return;
    if (!rev) throw new PlanError('请先在时间线上添加片段，等保存完成后再交接。');
    const result = await pluginApi('local/web-ai-bridge', { project: id })
      .post(`projects/${encodeURIComponent(id)}/desktop`, { rev });
    if (!result.ok) throw new PlanError(result.message);
    leave = !result.copied;
    modal.remove();
    await showDialog({
      title: result.copied ? '已将独立副本交给桌面版' : '已交给桌面版',
      body: [
        para(`请切到 OpenFilm 查看「${result.name}」。${result.visible ? '' : '如果窗口没有切换，请从最近工程打开它。'}`),
        para(result.copied ? '副本保存在工作台工程库。这里仍是联调工程，撤销不会改变桌面副本。'
          : '两边使用同一文件夹。当前页面将返回工程列表，请先在桌面版关闭该工程，再回工作台编辑。', 'wab-muted'),
      ],
      actions: [{ text: result.copied ? '返回联调工程' : '返回工程列表', primary: true }],
    });
  } catch (error) {
    modal.remove();
    await showDialog({ title: '交接未完成', body: [para(error instanceof PlanError ? error.message
      : '请确认工作台已更新并重启，时间线已保存，然后重试。')], actions: [{ text: '返回工作台', primary: true }] });
  } finally {
    modal.remove();
    if (leave && projectId() === id) location.replace('/');
    setBusy(false);
  }
}

/* ── clipboard actions ──────────────────────────────────────────────────── */

async function copyProject() {
  const id = projectId();
  if (!id) return;
  try {
    const { text, assets, clips } = await bridge.copy(id);
    if (await writeClipboard(text)) {
      toast(`已复制工程信息给 AI（${assets} 个素材，${clips} 个片段）。请到 Gemini 粘贴，再写下你的剪辑要求。${assets ? '' : ' 注意：工程里还没有素材。'}`);
    } else {
      showDialog({ title: '请手动复制', body: [para('浏览器没有允许写入剪贴板。请全选下面的文字并复制（Ctrl+A、Ctrl+C），再粘贴给 Gemini。')], area: { value: text, readOnly: true }, actions: [{ text: '关闭' }] });
    }
  } catch (e) {
    toast(`复制失败：${message(e)}`, { error: true });
  }
}

async function applyPlan(pasted) {
  const id = projectId();
  if (!id || busy) return;
  setBusy(true);
  try {
    const text = pasted ?? await readClipboard();
    if (projectId() !== id) throw new PlanError('当前工程已切换，请重新选择方案。');
    if (text == null || !text.trim()) { pasteDialog(id, text == null ? '无法直接读取剪贴板，请把 AI 输出的代码块粘贴到下面：' : '剪贴板是空的。请先在 Gemini 中复制 AI 输出的代码块，或粘贴到下面：'); return; }
    const prepared = await bridge.prepare(id, text);
    const { result } = prepared;
    if (prepared.duplicate && !result.ok) {
      const last = bridge.last(id);
      void showDialog({
        title: '这个方案已经应用过了',
        body: [
          para('同一个剪辑方案之前已在本工程执行过，时间线里已经有它的结果，没有再次应用。'),
          para(last ? '如需撤回上次 AI 修改，可点「撤销上次 AI 修改」。' : '如需继续修改，请重新「复制工程给 AI」，让 AI 基于最新时间线输出新方案。', 'wab-muted'),
        ],
        actions: [
          ...(last ? [{ text: '撤销上次 AI 修改', onClick: () => void undoLast(id) }] : []),
          { text: '取消' },
        ],
      });
      return;
    }
    if (!result.ok) { refusedDialog(id, result.errors, result.warnings); return; }
    if (prepared.duplicate) {
      const last = bridge.last(id);
      const r = await showDialog({
        title: '这个方案已经应用过了',
        body: [para('同一个剪辑方案之前已在本工程执行过。再次应用通常会重复插入片段。'), para('确定要再执行一次吗？', 'wab-muted')],
        actions: [
          ...(last ? [{ text: '撤销上次 AI 修改', onClick: () => { setTimeout(() => void undoLast(id), 0); } }] : []),
          { text: '取消' },
          { text: '仍要再次应用', value: 'yes', primary: true },
        ],
      });
      if (r?.value !== 'yes') return;
    }
    if (result.stale && !(await confirmDialog('时间线在复制之后有变化', [
      '复制工程给 AI 之后，时间线又被修改过（或方案没有写版本号），AI 看到的不是最新的时间线。',
      '方案已在当前时间线上逐项校验通过，可以继续应用；也可以取消后重新「复制工程给 AI」，让 AI 基于最新版本修改。',
    ], '仍然应用'))) return;
    if (projectId() !== id) throw new PlanError('当前工程已切换，请重新选择方案。');
    await ensureBuiltinAssets(id, result.ops);
    const done = await bridge.apply(id, prepared);
    resultDialog(id, prepared, done);
  } catch (e) {
    if (e instanceof PlanError) refusedDialog(id, [e.message], []);
    else refusedDialog(id, [`出现意外错误：${message(e)}`], []);
  } finally {
    setBusy(false);
  }
}

async function undoLast(id) {
  if (busy || projectId() !== id) return;
  setBusy(true);
  try {
    const last = bridge.last(id);
    if (!last) throw new PlanError('没有可以撤销的 AI 修改。');
    const revision = await bridge.revision(id);
    if (revision !== last.afterRev && !(await confirmDialog('撤销会一并撤回之后的改动', ['应用 AI 方案之后，时间线又被修改过。撤销会把时间线恢复到应用 AI 方案之前的样子，之后的改动也会被撤回（版本历史里仍能找回）。'], '仍然撤销'))) return;
    if (projectId() !== id) throw new PlanError('当前工程已切换，请重新确认撤销。');
    await bridge.undo(id, { expectedRev: revision, expectedLast: last });
    reviewUndoProject = null;
    toast('已撤销：时间线已恢复到应用 AI 方案之前。');
  } catch (e) {
    toast(`撤销失败：${message(e)}`, { error: true });
  } finally {
    setBusy(false);
  }
}

function setBusy(on) { busy = on; drawBar(); }
const message = (e) => (e instanceof Error ? e.message : String(e));

/** In clipboard / non-isolated mode, ensure built-in text or white transition assets exist before writing ops. */
async function ensureBuiltinAssets(id, ops) {
  if (!Array.isArray(ops) || !ops.length) return;
  const needsText = ops.some((op) => op?.op === 'insert' && op.clip?.src === BUILTIN_TEXT_SRC);
  const needsWhite = ops.some((op) => op?.op === 'insert' && op.clip?.src === BUILTIN_WHITE_SRC);
  if (!needsText && !needsWhite) return;
  const files = project(id).get()?.files ?? [];
  if (needsText && !files.some((f) => f?.path === BUILTIN_TEXT_SRC)) {
    try { await project(id).takeSaved?.('openfilm/text/text'); } catch { /* best-effort; OpenFilm may already have it or run offline */ }
  }
  if (needsWhite && !files.some((f) => f?.path === BUILTIN_WHITE_SRC)) {
    try {
      const res = await fetch(`/api/plugins/film/projects/${encodeURIComponent(id)}/transition-pages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'white', html: WHITE_PAGE_HTML }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch { /* best-effort */ }
  }
}

// Only the test Studio's private plugin copy calls this function.
function startReviewInbox({ origin, projectId: id, url, key, trailer, creative, projectCopy }) {
  if (window !== window.top || location.origin !== origin) return;
  const request = async (action, ticket, appliedRev) => {
    const response = await fetch(url, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6500),
      headers: { 'content-type': 'application/json', 'x-editor-key': key },
      body: JSON.stringify({ action, ticket, project: id, appliedRev }),
    });
    if (response.status === 409 && (await response.json()).replaced)
      throw new Error('Gemini 已更新待审方案。旧方案未应用，请核对即将显示的新方案。');
    if (!response.ok) throw new Error('这份方案已失效，或工程版本已变化。请让 Gemini 重新读取工程。');
    return response.json();
  };
  const available = () => !busy && projectId() === id && !document.querySelector('.wab-back');
  let failures = 0;
  async function poll() {
    try {
      if (!available()) return;
      const item = await request('peek');
      failures = 0;
      if (!item.pending || !available()) return;
      setBusy(true);
      try { await review(item); }
      catch (error) { toast(message(error), { error: true }); }
      finally { setBusy(false); }
    } catch {
      if (++failures === 3) toast('本机待审连接已关闭，请检查联调助手。', { error: true });
    } finally {
      if (failures < 3) setTimeout(poll, 1200);
    }
  }
  async function review({ stats: s, rev, ticket, batches, warnings, summary: idea }) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '查看实际剪辑操作';
    const code = document.createElement('pre');
    code.style.whiteSpace = 'pre-wrap';
    code.textContent = JSON.stringify(batches, null, 2);
    details.append(summary, code);
    const result = await showDialog({
      title: 'Gemini 待审方案',
      body: [
        para(projectCopy ? '只修改本次独立副本，原工程保持不变。请核对下方实际操作。'
          : creative ? '本次自由剪辑只修改 TrailerVerify 临时副本。请核对下方实际操作。'
          : trailer ? '仅修改 TrailerVerify 临时副本。交换末尾两段，配乐音量降到 20%。' : '本次只修改合成测试工程。确认前，时间线保持原样。'),
        ...(creative && idea ? [para('Gemini 的剪辑思路 · ' + idea)] : []),
        ...(creative ? [para('涉及片段 · ' + [...s.inserted, ...s.removed, ...s.changed].join('、'), 'wab-muted')] : []),
        para(`新增 ${s.inserted.length} 段，删除 ${s.removed.length} 段，修改 ${s.changed.length} 段。轨道 ${s.tracksBefore} → ${s.tracksAfter}，预计成片 ${s.duration} 秒。`),
        ...(warnings.length ? [list(warnings, 'wab-muted')] : []), details,
      ],
      actions: [{ text: '丢弃方案', value: 'discard' }, { text: '确认并应用', value: 'approve', primary: true }],
      focusFirst: true,
    });
    if (result?.value !== 'approve') {
      if (result?.value === 'discard') await request('discard', ticket);
      return;
    }
    if (projectId() !== id) throw new PlanError('工程已切换，请回到原合成工程。');
    const { plan } = await request('approve', ticket);
    let done, prepared;
    try {
      prepared = await bridge.prepare(id, JSON.stringify(plan));
      if (plan.project !== id || plan.rev !== rev || prepared.film.rev !== rev ||
          !prepared.result.ok || prepared.result.stale || prepared.duplicate ||
          stable(prepared.result.batches) !== stable(batches) ||
          await bridge.revision(id) !== rev || projectId() !== id) {
        throw new PlanError('编辑器状态或操作内容已变化，已取消应用。请重新提交。');
      }
      done = await bridge.apply(id, prepared);
    } catch (error) {
      await request('failed', ticket).catch(() => {});
      throw error;
    }
    if (trailer || projectCopy) reviewUndoProject = id;
    await request('result', ticket, done.rebased ? undefined : done.rev).catch(() => toast('已应用，助手未收到回执。请查看时间线。'));
    resultDialog(id, prepared, done);
  }
  void poll();
}

/* ── dialogs (plain DOM, Studio's colours where it has them) ─────────────── */

const CSS = `
.wab-back{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;font:13px/1.55 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
.wab-box{width:min(620px,92vw);max-height:84vh;display:flex;flex-direction:column;gap:10px;padding:18px 20px;border-radius:12px;background:var(--bg-panel,#202024);color:var(--text,#e8e8ea);border:1px solid var(--border,rgba(255,255,255,.12));box-shadow:0 18px 60px rgba(0,0,0,.45)}
.wab-box h2{margin:0;font-size:15px;font-weight:600}
.wab-body{overflow:auto;display:flex;flex-direction:column;gap:6px}
.wab-body p{margin:0}
.wab-body ul{margin:0;padding-left:18px}
.wab-muted{color:var(--text-muted,#a0a0a8)}
.wab-err{color:#ff8a80}
.wab-area{width:100%;min-height:160px;box-sizing:border-box;resize:vertical;padding:8px;border-radius:8px;border:1px solid var(--border,rgba(255,255,255,.15));background:rgba(0,0,0,.25);color:inherit;font:12px/1.4 ui-monospace,Consolas,monospace}
.wab-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.wab-btn{padding:6px 14px;border-radius:8px;border:1px solid var(--border,rgba(255,255,255,.18));background:transparent;color:inherit;cursor:pointer;font:inherit}
.wab-btn:hover{background:rgba(255,255,255,.08)}
.wab-primary{background:var(--accent,#4f7cff);border-color:transparent;color:#fff}
.wab-primary:hover{filter:brightness(1.1);background:var(--accent,#4f7cff)}
`;

function para(text, cls) { const p = document.createElement('p'); p.textContent = text; if (cls) p.className = cls; return p; }
function list(items, cls) { const ul = document.createElement('ul'); for (const t of items) { const li = document.createElement('li'); li.textContent = t; ul.append(li); } if (cls) ul.className = cls; return ul; }

/**
 * A dialog: title, body nodes, an optional text area, buttons. Resolves with the button pressed (its `value`), or
 * undefined when closed. Keys typed in it stay in it (the editor's shortcuts do not hear them).
 */
function showDialog({ title, body = [], area, actions, focusFirst = false }) {
  if (!document.getElementById('wab-style')) {
    const style = document.createElement('style');
    style.id = 'wab-style';
    style.textContent = CSS;
    document.head.append(style);
  }
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'wab-back';
    back.setAttribute('data-capture-hide', '');
    const box = document.createElement('div');
    box.className = 'wab-box';
    box.setAttribute('role', 'dialog');
    const h = document.createElement('h2');
    h.textContent = title;
    const content = document.createElement('div');
    content.className = 'wab-body';
    content.append(...body);
    let textarea = null;
    if (area) {
      textarea = document.createElement('textarea');
      textarea.className = 'wab-area';
      textarea.value = area.value ?? '';
      textarea.placeholder = area.placeholder ?? '';
      textarea.readOnly = Boolean(area.readOnly);
      textarea.spellcheck = false;
      content.append(textarea);
    }
    const row = document.createElement('div');
    row.className = 'wab-actions';
    const close = (value) => { back.remove(); resolve(value === undefined ? undefined : { value, text: textarea?.value ?? '' }); };
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `wab-btn${a.primary ? ' wab-primary' : ''}`;
      b.textContent = a.text;
      b.addEventListener('click', () => { if (a.onClick) a.onClick(textarea?.value ?? ''); close(a.value); });
      row.append(b);
    }
    box.append(h, content, row);
    back.append(box);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(undefined); });
    for (const type of ['keydown', 'keyup', 'keypress']) box.addEventListener(type, (e) => {
      e.stopPropagation();
      if (type === 'keydown' && e.key === 'Escape') close(undefined);
    });
    document.body.append(back);
    (textarea && !area.readOnly ? textarea : focusFirst ? row.firstElementChild : row.lastElementChild)?.focus();
    if (textarea && area.readOnly) textarea.select();
  });
}

async function confirmDialog(title, lines, yes) {
  const r = await showDialog({ title, body: lines.map((l) => para(l)), actions: [{ text: '取消' }, { text: yes, value: 'yes', primary: true }] });
  return r?.value === 'yes';
}

function pasteDialog(id, hint) {
  const last = bridge.last(id);
  void showDialog({
    title: '应用 AI 剪辑方案',
    body: [para(hint), para('只会读取其中的 JSON 剪辑方案，任何代码都不会被执行。', 'wab-muted')],
    area: { placeholder: '在这里粘贴（Ctrl+V）Gemini 输出的 ```json 代码块' },
    actions: [
      ...(last ? [{ text: '撤销上次 AI 修改', onClick: () => void undoLast(id) }] : []),
      { text: '取消' },
      { text: '应用', primary: true, onClick: (text) => { if (text.trim()) setTimeout(() => void applyPlan(text), 0); } },
    ],
  });
}

function refusedDialog(id, errors, warnings) {
  const fix = `我把你的剪辑方案粘贴到 OpenFilm 后，被校验拒绝了，原因如下：\n${errors.map((e) => `- ${e}`).join('\n')}\n请修正后重新输出完整的 \`\`\`json 剪辑方案（project 和 rev 保持不变）。`;
  const last = bridge.last(id);
  void showDialog({
    title: '没有应用：方案未通过校验',
    body: [
      para('时间线没有任何改动。原因：'),
      list(errors, 'wab-err'),
      ...(warnings.length ? [para('提示：', 'wab-muted'), list(warnings, 'wab-muted')] : []),
      para('可以点「复制错误给 AI」，粘贴回 Gemini 让它修正；或把修正后的方案粘贴到下面直接应用。', 'wab-muted'),
    ],
    area: { placeholder: '（可选）粘贴修正后的方案' },
    actions: [
      ...(last ? [{ text: '撤销上次 AI 修改', onClick: () => void undoLast(id) }] : []),
      { text: '复制错误给 AI', onClick: () => void writeClipboard(fix).then((ok) => toast(ok ? '已复制错误说明，请粘贴给 Gemini。' : '复制失败', { error: !ok })) },
      { text: '关闭' },
      { text: '应用粘贴的方案', primary: true, onClick: (text) => { if (text.trim()) setTimeout(() => void applyPlan(text), 0); } },
    ],
  });
}

function resultDialog(id, prepared, done) {
  const s = done.stats;
  const lines = [
    `新增 ${s.inserted.length} 个片段，删除 ${s.removed.length} 个，修改 ${s.changed.length} 个；轨道 ${s.tracksBefore} → ${s.tracksAfter} 条；成片约 ${s.duration} 秒。`,
  ];
  if (prepared.summary) lines.unshift(`AI 说明：${prepared.summary}`);
  const body = lines.map((l) => para(l));
  if (s.inserted.length) body.push(para(`新片段：${s.inserted.slice(0, 40).join('、')}${s.inserted.length > 40 ? ' …' : ''}`, 'wab-muted'));
  if (done.rebased) body.push(para('时间线在应用过程中有其他改动，OpenFilm 已按片段自动合并。', 'wab-muted'));
  if (done.warnings.length) body.push(list(done.warnings, 'wab-muted'));
  body.push(para('可以继续手动调整，或再次「复制工程给 AI」做增量修改。不满意可以一键撤销（也可在顶栏「版本历史」中找回任何版本）。', 'wab-muted'));
  toast(`已应用 AI 剪辑方案：+${s.inserted.length} −${s.removed.length} ~${s.changed.length}`);
  void showDialog({
    title: '已应用 AI 剪辑方案',
    body,
    actions: [{ text: '撤销本次修改', onClick: () => void undoLast(id) }, { text: '完成', primary: true }],
  });
}

/* Studio may show a plugin with a page module as an element somewhere; this one has nothing of its own to show
   beyond how to use it. */
export default class WebAiBridgeHelp extends HTMLElement {
  connectedCallback() {
    this.textContent = '网页 AI 剪辑桥：在剪辑界面顶栏使用「复制工程给 AI」和「应用 AI 剪辑方案」。';
    this.style.cssText = 'display:block;padding:16px;color:var(--text-muted,#999);font-size:13px';
  }
}
