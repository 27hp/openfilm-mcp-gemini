import { applyDomI18n, formatBytes, t } from '/i18n.js';

const $ = id => document.getElementById(id);
const key = document.querySelector('meta[name="local-key"]').content;
let state, quitting = false;
const tr = (key, params) => t(key, params, document.documentElement.lang);

function updateButtons() {
  if (!state) return;
  const typed = $('folderInput').value.trim();
  $('applyPath').disabled = state.busy || !typed;
  $('toggle').disabled = state.busy || (!state.name && !typed);
}

function renderProjects(state) {
  const box = $('projectsBox'), list = $('projects');
  if (!box || !list) return;
  const projects = Array.isArray(state.projects) ? state.projects : [];
  box.hidden = !!state.folder || !projects.length;
  list.replaceChildren();
  for (const project of projects) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'project-card' + (state.path === project.path ? ' selected' : '');
    card.dataset.projectPath = project.path;
    card.disabled = !!state.busy;
    const name = document.createElement('b');
    name.textContent = project.name;
    const meta = document.createElement('span');
    meta.className = 'project-path';
    meta.textContent = project.path;
    card.append(name, meta);
    list.append(card);
  }
}

function bytesLabel(bytes) {
  return formatBytes(bytes, document.documentElement.lang);
}

function render(next) {
  const prevPath = state?.path || '';
  state = next;
  if (document.documentElement.lang !== state.locale) {
    document.documentElement.lang = state.locale;
    applyDomI18n(document, state.locale);
  }
  $('locale').value = state.locale;
  $('name').textContent = state.name || tr('picker.noSelection');
  if (typeof state.path === 'string' && (state.path !== prevPath || !$('folderInput').value.trim())) {
    $('folderInput').value = state.path;
  }
  $('recent').hidden = !state.last;
  $('continue').disabled = !state.last || state.busy;
  if (state.last) {
    $('lastName').textContent=state.last.name+' · 已授权副本';
    $('lastScope').textContent='继续后自动连接 OpenFilmCut，'+(state.last.previews?'允许读取抽帧预览。':'不分享抽帧。')+
      (state.last.autoApply === false ? '每次应用仍需本机确认。' : '方案通过预检后自动应用到副本并推送至 OpenFilm 桌面版。');
  }
  renderProjects(state);
  $('choose').hidden = !!state.folder;
  $('options').hidden = !!state.folder;
  $('session').hidden = !state.folder;
  $('folder').textContent = state.folder || '';
  $('resume').hidden = !state.url;
  $('resume').href = state.url || '';
  $('message').textContent = state.active ? tr('picker.active') : state.busy ? tr('picker.prepareBusy') : '';
  renderProgress(state.progress);
  const cleanup = state.cleanup;
  $('cleanupResult').textContent = cleanup
    ? `已清理 ${cleanup.deletedCount} 个旧副本，释放 ${bytesLabel(cleanup.freedBytes)}` +
      (cleanup.keptCount ? `，保留 ${cleanup.keptCount} 个（当前、使用中、记住授权或近期副本）` : '') +
      (cleanup.errorCount ? `，${cleanup.errorCount} 个未能清理` : '') + '。'
    : '';
  $('cleanupCopies').disabled = !!state.busy;
  $('quitWorkbench').disabled = false;
  $('choose').disabled = $('previews').disabled = $('folderInput').disabled = state.busy;
  updateButtons();
  $('switch').disabled = state.busy;
  $('finish').disabled = state.active || state.busy;
}

function renderProgress(progress) {
  const showProgress = progress && progress.total > 0;
  $('progressBox').hidden = !showProgress;
  if (showProgress) {
    const percent = Math.min(100, Math.round((progress.done / progress.total) * 100));
    $('progressBar').style.width = percent + '%';
    $('progressText').textContent = `正在建立独立副本 ${progress.done} / ${progress.total}（${percent}%）` +
      (progress.totalBytes ? ` · ${bytesLabel(progress.copiedBytes)} / ${bytesLabel(progress.totalBytes)}` : '') +
      (progress.current ? ' · ' + progress.current : '');
  }
}

async function sync(action, valueOverride) {
  if (quitting) return;
  $('error').hidden = true;
  let value = valueOverride;
  if (action === 'resume') {
    value = state.last.id;
  } else if (action === 'setPath') {
    value = $('folderInput').value.trim();
  } else if (action === 'prepare' && valueOverride === undefined) {
    const typed = $('folderInput').value.trim();
    value = typed && typed !== (state.path || '')
      ? { previews: $('previews').checked, path: typed }
      : $('previews').checked;
  }
  if (action) {
    for (const element of document.querySelectorAll('button,input')) element.disabled = true;
    $('locale').disabled = true;
    const message = {
      choose:'picker.pickNative',
      setPath:'picker.checkPath',
      prepare:'picker.copyBusy',
      switch:'picker.switchBusy',
      finish:'picker.finishBusy',
      cleanupCopies:'picker.cleanupBusy',
    }[action];
    $('message').textContent = message ? tr(message) : '';
  }
  let preparing = action === 'prepare';
  const progressTimer = preparing ? setInterval(async () => {
    try {
      const response = await fetch('/status', { headers: { 'x-local-key': key } });
      if (!response.ok) return;
      const { progress } = await response.json();
      if (preparing) renderProgress(progress);
    } catch {}
  }, 350) : null;
  try {
    const response = await fetch(action ? '/control' : '/status', {
      method:action ? 'POST' : 'GET', redirect:'error',
      headers:{'x-local-key':key, 'content-type':'application/json'},
      body:action && JSON.stringify({action, run:state?.run, value}),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '页面已过期，请刷新。');
    if (quitting) return;
    render(result);
    if (result.busy) setTimeout(() => sync(), result.progress ? 350 : 1500);
    else if (result.active) setTimeout(() => sync(), 1500);
    if (['prepare','resume'].includes(action) && result.url) location.assign(result.url);
  } catch (error) {
    if (quitting) return;
    // A submitted path changes the selection token even when the copy fails.
    if (preparing && value?.path && !(error instanceof TypeError)) await sync();
    else if (state) render(state);
    $('error').hidden = false;
    const raw = String(error?.message || '');
    $('error').textContent = error instanceof TypeError
      ? '无法连接本机工作台。请重新打开「用 Gemini 剪辑工程」。'
      : raw;
  } finally {
    preparing = false;
    clearInterval(progressTimer);
    if (action) $('locale').disabled = quitting;
    if (action === 'setLocale') $('locale').value = state?.locale ?? document.documentElement.lang;
  }
}
applyDomI18n(document, document.documentElement.lang);
$('locale').value = document.documentElement.lang;
$('locale').onchange = () => sync('setLocale', $('locale').value);
$('choose').onclick = () => sync('choose');
$('applyPath').onclick = () => sync('setPath');
$('folderInput').oninput = () => updateButtons();
$('folderInput').onkeydown = (event) => {
  if (event.key === 'Enter' && $('folderInput').value.trim()) {
    event.preventDefault();
    sync('setPath');
  }
};
$('projects').onclick = (event) => {
  const card = event.target.closest('[data-project-path]');
  if (!card || card.disabled || !state || state.busy) return;
  const path = card.dataset.projectPath;
  $('folderInput').value = path;
  updateButtons();
  sync('prepare', { previews: $('previews').checked, path });
};
$('quitWorkbench').onclick = async () => {
  if (!state || quitting) return;
  if (!confirm(tr('picker.quitConfirm'))) return;
  quitting = true;
  for (const button of document.querySelectorAll('button')) button.disabled = true;
  $('message').textContent = tr('ui.quitBusy');
  try {
    const response = await fetch('/control', {
      method: 'POST', redirect: 'error',
      headers: { 'x-local-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'quitWorkbench', run: state.run }),
    });
    if (!response.ok) throw Error((await response.json()).error);
    $('message').textContent = tr('ui.quitRequested');
  } catch (error) {
    quitting = false;
    render(state);
    $('error').hidden = false;
    $('error').textContent = error instanceof TypeError ? '无法连接工作台，请确认它是否已结束。' : error.message;
  }
};
$('cleanupCopies').onclick = () => {
  if (!confirm('清理 7 天前且未在使用的临时副本？当前副本、正在使用的副本和记住授权的副本会自动保留。')) return;
  sync('cleanupCopies');
};
$('continue').onclick = () => sync('resume');
$('toggle').onclick = () => sync('prepare');
$('switch').onclick = () => sync('switch');
$('finish').onclick = () => sync('finish');
for (const el of document.querySelectorAll('input[readonly], code')) el.setAttribute('translate', 'no');
window.addEventListener('pageshow', () => sync());
