import { applyDomI18n, t } from '/i18n.js';

const $ = (id) => document.getElementById(id);
const key = document.querySelector('meta[name="local-key"]').content;
let state, quitting = false, activeError = null;

const lang = () => document.documentElement.lang || 'en';
const tr = (k, params) => t(k, params, lang());

function updateLocaleButtons(current) {
  const active = current === 'zh-CN' ? 'zh-CN' : 'en';
  for (const btn of document.querySelectorAll('.lang-btn[data-locale]')) {
    const selected = btn.dataset.locale === active;
    btn.classList.toggle('active', selected);
    btn.setAttribute('aria-pressed', String(selected));
  }
}

function showError(payload = null) {
  if (!payload) {
    activeError = null;
    $('error').hidden = true;
    $('error').textContent = '';
    return;
  }
  activeError = typeof payload === 'string'
    ? { text: payload }
    : { text: payload.error || '', errorCode: payload.errorCode, errorParams: payload.errorParams };
  renderActiveError();
}

function renderActiveError() {
  if (!activeError) {
    $('error').hidden = true;
    $('error').textContent = '';
    return;
  }
  const text = activeError.errorCode
    ? t(activeError.errorCode, activeError.errorParams || {}, lang())
    : activeError.text;
  $('error').hidden = !text;
  $('error').textContent = text;
}

function updateButtons() {
  if (!state) return;
  const typed = $('folderInput').value.trim();
  $('applyPath').disabled = state.busy || !typed;
  $('toggle').disabled = state.busy || (!state.name && !typed);
}

function renderProjects(s) {
  const box = $('projectsBox'), list = $('projects');
  if (!box || !list) return;
  const projects = Array.isArray(s.projects) ? s.projects : [];
  box.hidden = !!s.folder || !projects.length;
  list.replaceChildren();
  for (const project of projects) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'project-card' + (s.path === project.path ? ' selected' : '');
    card.dataset.projectPath = project.path;
    card.disabled = !!s.busy;
    const name = document.createElement('b');
    name.textContent = project.name;
    const meta = document.createElement('span');
    meta.className = 'project-path';
    meta.textContent = project.path;
    card.append(name, meta);
    list.append(card);
  }
}

function render(next) {
  const first = !state;
  const prevPath = state?.path || '';
  state = next;
  if (first || document.documentElement.lang !== state.locale) {
    document.documentElement.lang = state.locale;
    applyDomI18n(document, state.locale);
    updateLocaleButtons(state.locale);
  }
  if (state.errorCode || state.error) {
    showError({ error: state.error, errorCode: state.errorCode, errorParams: state.errorParams });
  } else if (activeError) {
    renderActiveError();
  }

  $('name').textContent = state.name || tr('picker.noSelection');
  if (typeof state.path === 'string' && (state.path !== prevPath || !$('folderInput').value.trim())) {
    $('folderInput').value = state.path;
  }
  $('recent').hidden = !state.last;
  $('continue').disabled = !state.last || state.busy;
  if (state.last) {
    $('lastName').textContent = tr('picker.lastSuffix', { name: state.last.name });
    const modeNote = tr(state.last.autoApply === false ? 'picker.lastScopeReview' : 'picker.lastScopeAuto');
    const previewNote = tr(state.last.previews ? 'picker.lastScopePreviewsOn' : 'picker.lastScopePreviewsOff');
    $('lastScope').textContent = `${modeNote} ${previewNote}`;
  }

  renderProjects(state);
  $('choose').hidden = !!state.folder;
  $('options').hidden = !!state.folder;
  $('session').hidden = !state.folder;
  $('folder').textContent = state.folder || '';
  $('resume').hidden = !state.url;
  $('resume').href = state.url || '';
  $('message').textContent = state.active ? tr('picker.active') : state.busy ? tr('picker.prepareBusy') : '';
  $('quitWorkbench').disabled = false;
  $('choose').disabled = $('previews').disabled = $('folderInput').disabled = state.busy;
  updateButtons();
  $('switch').disabled = state.busy;
  $('finish').disabled = state.active || state.busy;
}

async function sync(action, valueOverride) {
  if (quitting) return;
  if (action && action !== 'setLocale') showError();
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
    const messageKey = {
      choose: 'picker.pickNative',
      setPath: 'picker.checkPath',
      prepare: 'picker.copyBusy',
      switch: 'picker.switchBusy',
      finish: 'picker.finishBusy',
    }[action];
    if (messageKey) $('message').textContent = tr(messageKey);
  }
  const preparing = action === 'prepare';
  try {
    const response = await fetch(action ? '/control' : '/status', {
      method: action ? 'POST' : 'GET',
      redirect: 'error',
      headers: { 'x-local-key': key, 'content-type': 'application/json' },
      body: action && JSON.stringify({ action, run: state?.run, value }),
    });
    const result = await response.json();
    if (!response.ok) {
      if (quitting) return;
      if (preparing && value?.path) await sync();
      else if (state) render(state);
      showError(result.errorCode ? result : (result.error || tr('ui.refreshPage')));
      return;
    }
    if (quitting) return;
    render(result);
    if (result.busy || result.active) setTimeout(() => sync(), 1500);
    if (['prepare', 'resume'].includes(action) && result.url) location.assign(result.url);
  } catch (error) {
    if (quitting) return;
    if (state) render(state);
    showError(error instanceof TypeError ? tr('ui.pickerOffline') : String(error?.message || tr('ui.refreshPage')));
  } finally {
    if (action && !quitting) {
      for (const el of document.querySelectorAll('.lang-btn,#navTutorialBtn,#closeHelpBtn,#contactBtn,#closeContactBtn')) el.disabled = false;
    }
  }
}

// Contact Modal
let lastContactTrigger = null;
function setContactModalOpen(open) {
  const modal = $('contactModal');
  if (!modal) return;
  if (open) {
    lastContactTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : $('contactBtn');
    modal.hidden = false;
    $('contactBtn')?.setAttribute('aria-expanded', 'true');
    $('closeContactBtn')?.focus();
  } else {
    if (modal.hidden) return;
    modal.hidden = true;
    $('contactBtn')?.setAttribute('aria-expanded', 'false');
    const trigger = lastContactTrigger;
    lastContactTrigger = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }
}
$('contactBtn')?.addEventListener('click', () => setContactModalOpen($('contactModal')?.hidden));
$('closeContactBtn')?.addEventListener('click', () => setContactModalOpen(false));
$('contactBackdrop')?.addEventListener('click', () => setContactModalOpen(false));

// Help Drawer
function highlightHelpChapter() {
  for (const box of document.querySelectorAll('#helpDrawer .tut-box[data-help-chapter]')) {
    box.classList.toggle('is-current', box.dataset.helpChapter === 'safety');
  }
}
function setHelpDrawerOpen(open) {
  if (open) highlightHelpChapter();
  $('helpDrawer').hidden = !open;
  $('helpBackdrop').hidden = !open;
  $('navTutorialBtn')?.setAttribute('aria-expanded', String(open));
  if (open) $('closeHelpBtn')?.focus();
}
$('navTutorialBtn')?.addEventListener('click', () => setHelpDrawerOpen($('helpDrawer').hidden));
$('closeHelpBtn')?.addEventListener('click', () => setHelpDrawerOpen(false));
$('helpBackdrop')?.addEventListener('click', () => setHelpDrawerOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if ($('contactModal') && !$('contactModal').hidden) {
    setContactModalOpen(false);
    return;
  }
  if (!$('helpDrawer').hidden) setHelpDrawerOpen(false);
});

// Language switcher
for (const btn of document.querySelectorAll('.lang-btn[data-locale]')) {
  btn.addEventListener('click', () => {
    const next = btn.dataset.locale;
    if (!next || quitting || next === lang()) return;
    try { localStorage.setItem('openfilm.locale', next); } catch {}
    sync('setLocale', next);
  });
}

applyDomI18n(document, lang());
updateLocaleButtons(lang());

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
      method: 'POST',
      redirect: 'error',
      headers: { 'x-local-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'quitWorkbench', run: state.run }),
    });
    if (!response.ok) throw Error((await response.json()).error);
    $('message').textContent = tr('ui.quitRequested');
  } catch (error) {
    quitting = false;
    render(state);
    showError(error instanceof TypeError ? tr('ui.quitError') : error.message);
  }
};
$('continue').onclick = () => sync('resume');
$('toggle').onclick = () => sync('prepare');
$('switch').onclick = () => sync('switch');
$('finish').onclick = () => sync('finish');
for (const el of document.querySelectorAll('input[readonly], code')) el.setAttribute('translate', 'no');
window.addEventListener('pageshow', () => sync());
