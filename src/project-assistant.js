import { applyDomI18n, formatBytes, t } from '/i18n.js';

const $ = (id) => document.getElementById(id);
const key = document.querySelector('meta[name="local-key"]').content;
let state, busy = false, quitting = false, seq = 0;
let keyframeUiError = '', approvalMode = '', approvalScrollPending = false;
let priorPendingNow = false, ngrokDomainDirty = false, lastSavedNgrokDomain;
let activeError = null;
let lastManualOAuthSignature = '';
let workspaceTab = 'precut';
let stage2PeekConnect = false;
let previewFrames = 12;
let currentHelpChapter = 'connect';
let lastLightboxTrigger = null;
let activeLightboxCaptionKey = '';
let lastContactTrigger = null;
let starToastTimer = null;
let starToastShown = false;

const CORE_MCP_TOOLS = ['get_project_summary', 'validate_plan', 'submit_plan'];
const ON_DEMAND_MCP_TOOLS = ['get_timeline', 'get_visual_preview'];

const lang = () => document.documentElement.lang || 'en';
const tr = (k, params) => t(k, params, lang());
const approvalStorageKey = 'openfilm.pendingApproval';
const starPromptStorageKey = 'openfilm.starPrompt.dismissed';

function consumeApprovalHash() {
  const linkedApproval = /^#approve=([a-f0-9]{16})$/.exec(location.hash)?.[1];
  if (!linkedApproval) return;
  try { sessionStorage.setItem(approvalStorageKey, JSON.stringify({ receipt: linkedApproval, savedAt: Date.now() })); } catch {}
  approvalScrollPending = true;
  history.replaceState(null, '', location.pathname + location.search);
}
consumeApprovalHash();
window.addEventListener('hashchange', consumeApprovalHash);

function pendingReceipt() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(approvalStorageKey) || 'null');
    if (!saved || !/^[a-f0-9]{16}$/.test(saved.receipt) || !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > 120_000) {
      sessionStorage.removeItem(approvalStorageKey);
      return null;
    }
    return saved.receipt;
  } catch { return null; }
}
function clearPendingReceipt() {
  try { sessionStorage.removeItem(approvalStorageKey); } catch {}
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
function showKeyframeError(text = '') {
  if (!text || !$('kfResult') || !$('kfStatus')) return false;
  keyframeUiError = text;
  $('keyframeBox')?.classList.remove('kf-done');
  $('kfResult').hidden = false;
  $('kfStatus').className = 'kf-status warn';
  $('kfStatus').textContent = text;
  for (const id of ['openKeyframesDir', 'copyKfPath', 'copyKfNote']) $(id).hidden = true;
  return true;
}

function updateLocaleButtons(current) {
  const active = current === 'zh-CN' ? 'zh-CN' : 'en';
  for (const btn of document.querySelectorAll('.lang-btn[data-locale]')) {
    const selected = btn.dataset.locale === active;
    btn.classList.toggle('active', selected);
    btn.setAttribute('aria-pressed', String(selected));
  }
}

function updateWorkspaceTabButtons() {
  for (const btn of document.querySelectorAll('[data-workspace-tab]')) {
    const active = btn.dataset.workspaceTab === workspaceTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
}

function updatePreviewFrameButtons() {
  for (const btn of document.querySelectorAll('[data-preview-frames]')) {
    const active = Number(btn.dataset.previewFrames) === previewFrames;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  if ($('previewFrameCount')) $('previewFrameCount').value = String(previewFrames);
}

const AUDIO_LABEL_KEYS = {
  waveform: 'keyframes.audioShortWaveform',
  waveform_bgm: 'keyframes.audioShortBgm',
  waveform_all: 'keyframes.audioShortAll',
  audio_only: 'keyframes.audioShortOnly',
  none: 'keyframes.audioShortNone',
};

function readKfForm() {
  const minRaw = Math.min(36, Math.max(1, Math.round(Number($('kfMinFrames').value) || 6)));
  const maxRaw = Math.min(36, Math.max(1, Math.round(Number($('kfMaxFrames').value) || 12)));
  const intervalSec = Math.min(30, Math.max(0.5, Math.round((Number($('kfInterval').value) || 2.5) * 10) / 10));
  const audioMode = $('kfAudio').value || 'waveform';
  return {
    minFrames: Math.min(minRaw, maxRaw),
    maxFrames: Math.max(minRaw, maxRaw),
    intervalSec,
    audioMode,
  };
}

function updateKfSummary() {
  if (!$('kfSummary')) return;
  const { minFrames, maxFrames, intervalSec, audioMode } = readKfForm();
  const framePart = audioMode === 'audio_only'
    ? tr('keyframes.summaryNoFrames')
    : minFrames === maxFrames
      ? tr('keyframes.summaryFixed', { count: maxFrames })
      : tr('keyframes.summaryRange', { min: minFrames, max: maxFrames, interval: intervalSec });
  $('kfSummary').textContent = `${framePart} · ${tr(AUDIO_LABEL_KEYS[audioMode] || AUDIO_LABEL_KEYS.waveform)}`;
}

function renderKeyframes(s, inStage3) {
  const box = $('keyframeBox');
  if (!box) return;
  const hasMedia = (s.info?.videoCount || 0) > 0 || (s.info?.audioCount || 0) > 0;
  box.hidden = !hasMedia;
  if (!hasMedia) return;
  const kf = s.keyframes || {};
  const running = !!kf.running;
  const hasOutput = !running && !kf.error && !keyframeUiError && Array.isArray(kf.files) && kf.files.length > 0 && !!kf.outDir;
  if (running || kf.error) keyframeUiError = '';

  box.classList.toggle('kf-done', hasOutput);
  $('exportKeyframes').disabled = running || busy;
  $('exportKeyframes').className = hasOutput ? 'link-btn' : 'btn-primary';
  $('exportKeyframes').textContent = running
    ? (kf.total > 0 ? tr('keyframes.generatingProgress', { done: kf.done, total: kf.total }) : tr('keyframes.generating'))
    : hasOutput ? tr('precut.reexportBtn') : tr('precut.exportBtn');

  $('toggleKfOpts').className = hasOutput ? 'link-btn' : 'btn-subtle';
  $('toggleKfOpts').textContent = tr($('kfOpts').hidden ? 'precut.optsBtn' : 'precut.optsCollapse');
  if ($('kfGeminiLink')) $('kfGeminiLink').hidden = !(hasOutput && inStage3);

  for (const id of ['kfMinFrames', 'kfMaxFrames', 'kfInterval', 'kfAudio']) $(id).disabled = running;
  for (const btn of document.querySelectorAll('[data-kf-preset]')) btn.disabled = running;

  const resBox = $('kfResult');
  const statusEl = $('kfStatus');
  if (running) {
    resBox.hidden = false;
    statusEl.className = 'kf-status';
    statusEl.textContent = kf.total > 0
      ? tr('keyframes.statusWorking', { done: kf.done, total: kf.total })
      : tr('keyframes.statusPreparing');
    $('openKeyframesDir').hidden = $('copyKfPath').hidden = $('copyKfNote').hidden = true;
  } else if (kf.error) {
    resBox.hidden = false;
    statusEl.className = 'kf-status warn';
    statusEl.textContent = kf.error;
    $('openKeyframesDir').hidden = $('copyKfPath').hidden = $('copyKfNote').hidden = true;
  } else if (keyframeUiError) {
    resBox.hidden = false;
    statusEl.className = 'kf-status warn';
    statusEl.textContent = keyframeUiError;
    $('openKeyframesDir').hidden = $('copyKfPath').hidden = $('copyKfNote').hidden = true;
  } else if (hasOutput) {
    resBox.hidden = false;
    statusEl.className = 'kf-status good';
    const parts = [];
    if (kf.imageCount > 0) {
      parts.push(tr('keyframes.statusImages', { count: kf.imageCount }) + (kf.totalFrames > 0 ? tr('keyframes.statusFramesTotal', { count: kf.totalFrames }) : ''));
    }
    if (kf.audioCount > 0) parts.push(tr('keyframes.statusAudio', { count: kf.audioCount }));
    const sep = lang() === 'zh-CN' ? '、' : ', ';
    const tip = kf.packed
      ? tr('keyframes.tipPacked', { count: kf.imageCount }) + (kf.droppedCount ? tr('keyframes.tipDropped', { count: kf.droppedCount }) : '')
      : kf.files.length > 10
        ? tr('keyframes.tipOverLimit', { count: kf.files.length })
        : '';
    statusEl.textContent = tr('keyframes.statusDone', { parts: parts.join(sep), tip });
    $('kfPathValue').value = kf.outDir;
    $('kfNoteValue').value = kf.note || '';
    $('openKeyframesDir').hidden = false;
    $('copyKfPath').hidden = true;
    $('copyKfNote').hidden = !kf.note;
  } else {
    resBox.hidden = true;
  }
}

function renderNgrok(s) {
  const pre = $('ngrokPrecheck');
  if (!pre) return;
  const info = s.ngrok || {};
  const domainInput = $('ngrokDomain');
  const savedDomain = s.ngrokDomain || '';
  if (savedDomain !== lastSavedNgrokDomain) {
    $('ngrokDomainOptions').open = Boolean(savedDomain);
    lastSavedNgrokDomain = savedDomain;
  }
  if (domainInput) {
    if (document.activeElement !== domainInput && (!ngrokDomainDirty || domainInput.value === savedDomain)) {
      domainInput.value = savedDomain;
      ngrokDomainDirty = false;
    }
    domainInput.disabled = !!s.active || !!info.task?.running;
  }
  if ($('saveNgrokDomain')) $('saveNgrokDomain').disabled = !!s.active || !!info.task?.running || busy;
  if ($('ngrokDomainHint')) $('ngrokDomainHint').textContent = tr(s.ngrokDomain ? 'ngrok.domainEnabled' : 'ngrok.domainHint');

  const task = info.task || {};
  const credential = info.credential || {};
  const awaitingUser = credential.phase === 'awaiting_user';
  const hasCredentialStatus = !!credential.phase && credential.phase !== 'idle';
  const credOk = !!info.credentialReady;

  if ($('forgetNgrokToken')) {
    $('forgetNgrokToken').hidden = !credOk;
    $('forgetNgrokToken').disabled = !!task.running || busy || awaitingUser;
  }

  const ready = info.ready !== undefined ? !!info.ready : s.ngrokReady !== false;
  pre.hidden = ready && !hasCredentialStatus;
  if (pre.hidden) return;

  const binOk = !!info.binaryReady;
  $('ngrokBinRow').hidden = binOk;
  $('downloadNgrok').hidden = binOk;
  $('downloadNgrok').disabled = !!task.running || busy || awaitingUser;
  $('ngrokBinaryStatus').textContent = task.running
    ? tr(task.phase === 'verify' ? 'ngrok.verifying' : task.phase === 'extract' ? 'ngrok.extracting' : 'ngrok.downloading')
    : tr('ngrok.binMissing');
  $('ngrokProgressBox').hidden = !task.running;
  if (task.running) {
    const percent = Number.isFinite(task.percent) ? Math.min(100, task.percent) : null;
    $('ngrokProgressBar').value = percent !== null ? percent : 35;
    $('ngrokProgressText').textContent = percent !== null
      ? tr('ngrok.downloadedPct', { percent }) + (task.total ? ` (${formatBytes(task.received, lang())} / ${formatBytes(task.total, lang())})` : '')
      : tr('ngrok.downloading');
  }

  const canImport = info.systemConfigDetected && !credOk;
  $('ngrokTokenRow').hidden = !binOk && !hasCredentialStatus && !canImport;
  $('importSystemNgrokToken').hidden = !canImport;
  $('importSystemNgrokToken').disabled = busy || awaitingUser;
  const tokenStatusKey = ({
    awaiting_user: 'ngrok.tokenAwaiting',
    saved: 'ngrok.tokenSaved',
    cancelled: 'ngrok.tokenCancelled',
    error: 'ngrok.tokenError',
  })[credential.phase] || '';
  $('ngrokTokenStatus').hidden = !tokenStatusKey;
  $('ngrokTokenStatus').textContent = tokenStatusKey ? tr(tokenStatusKey) : '';
  $('configureNgrokToken').disabled = !!task.running || busy || awaitingUser;

  const error = credential.error || task.error;
  $('ngrokTaskError').hidden = !error;
  $('ngrokTaskError').textContent = error || '';
}

function renderPreviewSheet(s) {
  const box = $('previewSheetBox');
  if (!box) return;
  const p = s.preview || {};
  const running = !!p.running;
  const hasOutput = !running && !p.error && !!p.outDir && !!p.file;

  $('previewInner')?.classList.toggle('preview-done', hasOutput);
  for (const btn of document.querySelectorAll('[data-preview-frames]')) btn.disabled = running || busy;
  $('exportPreviewSheet').disabled = running || busy;
  $('exportPreviewSheet').className = hasOutput ? 'link-btn' : 'btn-primary';
  $('exportPreviewSheet').textContent = running
    ? tr('preview.exporting')
    : hasOutput ? tr('postcut.reexportBtn') : tr('postcut.exportBtn');

  const resBox = $('previewSheetResult');
  const statusEl = $('previewSheetStatus');
  if (running) {
    resBox.hidden = false;
    statusEl.className = 'kf-status';
    statusEl.textContent = tr('preview.statusWorking');
    $('openPreviewDir').hidden = $('copyPreviewNote').hidden = true;
  } else if (p.error) {
    resBox.hidden = false;
    statusEl.className = 'kf-status warn';
    statusEl.textContent = p.error;
    $('openPreviewDir').hidden = $('copyPreviewNote').hidden = true;
  } else if (hasOutput) {
    resBox.hidden = false;
    statusEl.className = 'kf-status good';
    statusEl.textContent = tr('postcut.statusDone', { count: p.frameCount });
    $('previewNoteValue').value = p.note || '';
    $('openPreviewDir').hidden = false;
    $('copyPreviewNote').hidden = !p.note;
  } else {
    resBox.hidden = true;
  }
}

function dcrReasonText(reason) {
  const k = `monitor.dcrReason.${reason}`;
  const translated = tr(k);
  return translated === k ? tr('monitor.dcrReason.unknown') : translated;
}

function authFailureText(code) {
  if (!code) return '';
  const k = `monitor.authFailure.${code}`;
  const translated = tr(k);
  return translated === k ? '' : translated;
}

function manualOAuthTriggerSignature(s) {
  if (!s || s.offline || s.token || s.phase === 'closed' || s.phase === 'local_review') return '';
  const parts = [];
  if (s.authFailure === 'callback_unpinned') parts.push('auth:callback_unpinned');
  if (s.http?.authorize === 409) parts.push('http:auth409');
  if (s.phase === 'awaiting_redirect' || s.stage === 'awaiting_redirect') parts.push('stage:awaiting_redirect');
  if (s.http?.register >= 400 && s.registerReason) parts.push(`dcr:${s.http.register}:${s.registerReason}`);
  return parts.join('|');
}

function renderMonitorDiagnostic(s) {
  const box = $('monitorDiagnostic');
  if (!box) return;
  if (s.offline || s.phase === 'local_review' || s.token || s.pending) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const items = [];
  if (s.http?.register >= 400 && s.registerReason) {
    items.push({
      title: tr('monitor.dcrRejected', { reason: dcrReasonText(s.registerReason) }),
      body: tr('monitor.dcrFallbackHint'),
    });
  }
  const failure = authFailureText(s.authFailure);
  if (failure) {
    items.push({
      title: tr('monitor.authFailurePrefix'),
      body: failure,
    });
  }
  box.replaceChildren();
  if (!items.length) {
    box.hidden = true;
    return;
  }
  for (const item of items) {
    const titleEl = document.createElement('b');
    titleEl.textContent = item.title;
    const bodyEl = document.createElement('span');
    bodyEl.textContent = item.body;
    box.append(titleEl, bodyEl);
  }
  box.hidden = false;
}

function connectionDetail(s) {
  if (!s.run || s.phase === 'local_review') return '';
  const http = s.http || {};
  const zh = lang() === 'zh-CN';
  const stages = zh
    ? [['discovery', '服务发现'], ['register', '自动注册'], ['authorize', '发起授权'], ['interaction', '核对页'], ['resume', '授权回跳'], ['token', '令牌'], ['mcp', 'MCP'], ['authenticatedRequest', '携带令牌的请求']]
    : [['discovery', 'Discovery'], ['register', 'DCR'], ['authorize', 'Auth'], ['interaction', 'Approve'], ['resume', 'Resume'], ['token', 'Token'], ['mcp', 'MCP'], ['authenticatedRequest', 'Auth MCP']];
  const details = stages.filter(([k]) => http[k]).map(([k, label]) => `${label} ${http[k]}`);
  const catalog = s.authenticatedList
    ? (zh ? '已获取授权工具列表' : 'Authorized tools loaded')
    : s.catalog
      ? (zh ? '仅获取了公开工具列表' : 'Public catalog only')
      : (zh ? '未获取工具列表' : 'Tools not fetched');
  const failure = authFailureText(s.authFailure);
  if (failure && !s.token && !s.pending) return `${tr('monitor.authFailurePrefix')} · ${failure}`;
  const dcrRejected = http.register >= 400 && s.registerReason && !s.token && !s.pending
    ? tr('monitor.dcrRejected', { reason: dcrReasonText(s.registerReason) })
    : '';
  const hint = !s.token && !s.pending && (http.authenticatedRequest === 401 || http.token === 400)
    ? (zh ? '令牌未通过验证，请在 Gemini 连接器详情检查是否需要重新关联。' : 'Token rejected; check connector settings in Gemini.')
    : '';
  return [s.reason === 'timeout' ? (zh ? '本轮已超时。' : 'Session timed out.') : '', dcrRejected, ...details, catalog, hint].filter(Boolean).join(' · ');
}

function tutorialPromptFor(info) {
  if (lang() !== 'zh-CN') {
    return `You are the editor and motion-graphics executor for the OpenFilm project "${info.name}". Call @OpenFilmCut directly to create a playable cut instead of only giving text suggestions.

1. Call get_project_summary to inspect assets, inline tracks, rev, and supported capabilities (built-in transitions, text titles, CC0 SFX/music library, and custom HTML/Canvas page effects).
2. Inspect the HD keyframe contact sheets and audio/waveforms I dragged into this chat to pick clean in/out points (avoiding black frames, blur, and end-slate watermarks), and use fit: "cover".
3. Cut a rhythmic ~15-20s edit with matching transitions, titles, SFX/music, or custom HTML/Canvas motion graphics (op: "page").
4. Run validate_plan and fix any errors until ok is true.
5. Call submit_plan once to apply in place and push directly to OpenFilm Desktop.
6. Summarize the shots, timing, transitions/effects, and total duration.`;
  }
  return `你是当前 OpenFilm 工程「${info.name}」的剪辑与动效执行器。请直接调用 @OpenFilmCut 原地完成一版可播放成片，不要只给文字建议。

1. 调用 get_project_summary 读取当前工程素材、内联时间线 tracks、版本 rev 与支持能力（内置转场、text 标题、内置音效配乐库与 page 自定义 HTML/Canvas 动效）。
2. 结合我拖入对话框的高清关键帧拼图与音频/波形图挑选最佳入出点，避开黑屏、糊帧与片尾水印；画面统一使用 fit: "cover"。
3. 编排约 15~20 秒成片节奏，搭配合适转场、标题、音效/配乐或自定义 HTML/Canvas 动效层（op: "page"）。
4. 调用 validate_plan 预检；若报错请自行修正直到 ok 为 true。
5. 预检通过后调用 submit_plan 原地写入并直推 OpenFilm 桌面版。
6. 完成后简述镜头入出点、转场/动效设计与成片总时长。`;
}

function promptFor(info) {
  if (lang() !== 'zh-CN') {
    return `Act as the video editor for "${info.name}" and create a bold re-cut clearly different from the original. Inspect the HD keyframe contact sheets and audio/waveforms I dragged into this chat, call get_project_summary (which includes tracks and rev) to verify assets and timeline, run validate_plan until ok is true, then submit with submit_plan.`;
  }
  return `请作为剪辑师对「${info.name}」大胆重剪，做一版和原片明显不同的成片。请先结合我拖入对话框的高清关键帧拼图与音频/波形图选镜定节奏，并调用 get_project_summary（已含 tracks 与 rev）核对素材与时间线，validate_plan 预检通过后用 submit_plan 提交。`;
}

function setFlowStep(id, num, status) {
  const el = $(id);
  if (!el) return;
  el.className = 'flow-step' + (status ? ' ' + status : '');
  const idx = el.querySelector('.flow-idx');
  if (idx) idx.textContent = status === 'done' ? '✓' : String(num);
}

function renderFlowchart(s, { stage2, stage25, stage3, appliedCount }) {
  if (!$('flowBanner')) return;
  $('flowBanner').hidden = !!s.offline;
  if (s.offline) return;

  const step1Done = stage2 || stage25 || stage3;
  const step2Done = stage3;
  const step3Done = stage3 && appliedCount > 0 && !s.awaitingSubmit;

  setFlowStep('flowStep1', 1, step1Done ? 'done' : 'active');
  setFlowStep('flowStep2', 2, step2Done ? 'done' : (stage2 || stage25) ? 'active' : '');
  setFlowStep('flowStep3', 3, step3Done ? 'done' : stage3 ? 'active' : '');
}

function renderConfirmBox(confirmBox, mode, receipt, disabled) {
  const renderKey = `${mode}:${lang()}`;
  if (approvalMode !== renderKey) {
    confirmBox.replaceChildren();
    if (mode) {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = mode === 'linked' ? 'approve' : 'approvePending';
      button.className = 'btn-primary btn-lg';
      button.textContent = tr('step2.confirmBtn');
      confirmBox.append(button);
    }
    approvalMode = renderKey;
  }
  confirmBox.hidden = !mode;
  if (!mode) return;
  const button = $(mode === 'linked' ? 'approve' : 'approvePending');
  button.disabled = disabled;
  button.onclick = mode === 'linked' ? () => sync('approve', receipt) : () => sync('approvePending');
}

function render(s) {
  const first = !state;
  const justForgot = s.forgotten && !state?.forgotten;
  const localeChanged = document.documentElement.lang !== s.locale;
  state = s;
  if (localeChanged || first) {
    document.documentElement.lang = s.locale;
    applyDomI18n(document, s.locale);
    updateLocaleButtons(s.locale);
    updateKfSummary();
    updatePreviewFrameButtons();
    syncGuideImageAlts();
    if (!s.info.pickerUrl && $('prompt')) $('prompt').textContent = promptFor(s.info);
    if ($('tutorialPromptText')) $('tutorialPromptText').value = tutorialPromptFor(s.info);
  }
  if (s.errorCode || s.error) {
    showError({ error: s.error, errorCode: s.errorCode, errorParams: s.errorParams });
  } else if (activeError) {
    renderActiveError();
  }

  const { name, stage, duration, videoCount, audioCount, pickerUrl } = s.info;
  $('title').textContent = tr('project.header', { name });
  const meta = [
    tr('project.resolution', { width: stage.w, height: stage.h }),
    tr('project.duration', { count: duration }),
  ];
  $('meta').textContent = meta.join(' · ');

  if (first) {
    if (!pickerUrl) $('prompt').textContent = promptFor(s.info);
    if (pickerUrl) {
      $('picker').hidden = false;
      $('pickerSep').hidden = false;
      $('back').href = pickerUrl;
      $('autoApplyOption').hidden = true;
      $('autoApply').checked = !!s.info.autoApply;
      $('previewOption').hidden = !videoCount;
      $('previews').checked = s.info.previews;
      $('standalonePromptBox').hidden = true;
    } else {
      $('standalonePromptBox').hidden = false;
    }
  }

  const phase = s.phase;
  const ready = phase === 'oauth_ready';
  const local = phase === 'local_review';
  const waiting = phase === 'awaiting_redirect';
  const reconnecting = phase === 'starting' && !!s.stored;
  const closed = !s.active && !!s.run;
  const hasAuthenticatedCall = Object.values(s.calls ?? {}).some((result) => result === 'ok');
  const appliedCount = (s.autoApply && s.autoApply.appliedCount) || (s.reviewStage === 'applied' ? 1 : 0);
  const toolsSynced = !!s.authenticatedList || hasAuthenticatedCall || appliedCount > 0;
  const retry = s.canReconnect;
  const ngrokInfo = s.ngrok || {};
  const ngrokReady = ngrokInfo.ready !== undefined ? !!ngrokInfo.ready : s.ngrokReady !== false;

  $('offline').hidden = !!pickerUrl || !!s.active || !!s.offline || s.reviewStage === 'applied';
  if (first && (location.hash === '#paste' || closed) && !$('offline').hidden) {
    $('advancedPanel').open = true;
    $('offline').open = true;
  }
  if (s.offline) $('planText').value = '';

  const locked = !!s.run && !retry;
  $('continuousOption').hidden = !pickerUrl;
  if (first || locked || justForgot) $('continuous').checked = first && !!pickerUrl ? true : !!s.info.continuous;
  $('continuous').disabled = locked;
  $('autoApplyOption').hidden = true;
  $('autoApply').checked = !!s.info.autoApply;
  $('autoApply').disabled = true;
  $('forget').hidden = !s.stored || !!s.active || !!s.busy;
  $('previews').disabled = locked;
  if ($('previews').disabled) $('previews').checked = s.info.previews;

  const continuous = $('continuous').checked;
  const autoApply = !!pickerUrl && !!s.info.autoApply;
  $('window').hidden = locked && (!continuous || closed);
  $('window').textContent = tr(continuous ? 'project.windowContinuous' : 'project.windowSingle');

  // Top status pill
  const statusEl = $('status');
  statusEl.textContent = tr(local ? 'ui.status.localReview' : closed ? 'ui.status.closed' : ready
    ? (s.token ? 'ui.status.authorized' : 'ui.status.awaitingAuthorization')
    : waiting ? 'ui.status.awaitingCallback'
      : reconnecting ? 'step1.reconnectingTitle'
        : s.active ? 'ui.status.connecting' : 'ui.status.ready');
  statusEl.className = 'pill' + (
    ready && s.token ? ' good'
      : waiting || (ready && !s.token) || local ? ' warn'
        : s.active ? ' active' : ''
  );

  // Context bar disconnect button (ONLY shown when connected or in local_review)
  const showDisconnect = !!s.active || local;
  $('toggle').hidden = !showDisconnect;
  $('toggle').textContent = tr(local ? 'project.endReview' : 'project.disconnectShort');
  $('toggle').disabled = phase === 'closing' || busy;

  const n = Math.max(0, Math.ceil((s.expires - Date.now()) / 1000));
  $('time').hidden = !s.expires;
  $('time').textContent = s.expires
    ? (local ? (lang() === 'zh-CN' ? '待审 ' : 'Review ') : '') + [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, '0')).join(':')
    : '';

  // Manual OAuth auto-expand on 409 / DCR 400 (NOT on normal awaiting_redirect!)
  const manualSig = manualOAuthTriggerSignature(s);
  const autoExpandManual = !s.offline && !s.token && !closed && !local && (
    s.authFailure === 'callback_unpinned'
    || s.http?.authorize === 409
    || (s.http?.register >= 400 && !!s.registerReason)
  );
  const showManualCallback = !s.token && !closed && !local && (waiting || s.stage === 'awaiting_redirect' || s.authFailure === 'callback_unpinned' || s.http?.authorize === 409);
  $('callback').hidden = !showManualCallback;
  $('callback').classList.toggle('ngrok-precheck', autoExpandManual);
  if (autoExpandManual && manualSig && manualSig !== lastManualOAuthSignature) {
    if ($('advancedPanel')) $('advancedPanel').open = true;
    if ($('manualOAuthBox')) $('manualOAuthBox').open = true;
    lastManualOAuthSignature = manualSig;
  } else if (!autoExpandManual) {
    lastManualOAuthSignature = '';
  }

  // Stage detection
  const pendingNow = ready && !!s.pending && s.pending > Date.now();
  if (!pendingNow) stage2PeekConnect = false;
  const receipt = pendingReceipt();
  if (['approved', 'duplicate', 'expired', 'closed'].includes(s.approval) || local || closed || (s.pending && s.pending <= Date.now())) clearPendingReceipt();
  const pendingStarted = !!pendingNow && !priorPendingNow;
  priorPendingNow = !!pendingNow;

  const stage3 = !!s.offline || local || (!!s.token && toolsSynced);
  const stage25 = !stage3 && !!s.token && !toolsSynced;
  const stage2 = !stage3 && !stage25 && pendingNow;
  const stage1Active = !stage3 && !stage25 && !stage2 && !!s.active;
  const stage0Idle = !stage3 && !stage25 && !stage2 && !stage1Active;

  // Step 1 content (ultra-minimal)
  const tokenRejected = !s.token && (s.http?.token === 400 || s.http?.authenticatedRequest === 401);
  const canStart = !s.offline && !s.active && !local && (!closed || retry);
  const needsNgrok = canStart && !ngrokReady;
  const showUrlSetup = !!s.url && !s.token && !reconnecting;

  $('setup').hidden = !showUrlSetup;
  $('url').value = s.url || '';
  const root = /^https:\/\/[a-z0-9-]+\.ngrok-free\.(?:dev|app)\/project\/mcp$/.test(s.url || '') ? new URL('/', s.url).href : '';
  $('ngrokWarmup').hidden = !root;
  if (root) $('ngrokRoot').href = root;
  else $('ngrokRoot').removeAttribute('href');
  $('connect').href = 'https://gemini.google.com/customize/connectors';

  $('devmodeSyncBox').hidden = !stage25;
  $('step1StartBar').hidden = !canStart;
  if (canStart) {
    $('step1ActionsRow').hidden = !ngrokReady;
    $('step1ConnectBtn').textContent = tr(retry ? 'step1.reconnectBtn' : 'step1.connectBtn');
    $('step1ConnectBtn').disabled = (closed && !retry) || phase === 'closing' || busy || !!s.ngrok?.task?.running || s.ngrok?.credential?.phase === 'awaiting_user';
  }

  // Step 1 title & concise 1-line description
  const oneTitle = $('oneTitle');
  const guide = $('guide');
  if (needsNgrok) {
    oneTitle.textContent = tr('step1.ngrokTitle');
    guide.textContent = tr('step1.ngrokSub');
    guide.hidden = false;
  } else if (reconnecting) {
    oneTitle.textContent = tr('step1.reconnectingTitle');
    guide.textContent = tr('step1.reconnectingDesc');
    guide.hidden = false;
  } else if (stage25) {
    oneTitle.textContent = tr('step1.syncTitle');
    guide.textContent = tr('step1.syncDesc');
    guide.hidden = false;
  } else if (showUrlSetup) {
    oneTitle.textContent = tr(tokenRejected ? 'steps.relink' : 'step1.title');
    guide.textContent = '';
    guide.hidden = true;
    $('urlHint').textContent = s.problem || tr(
      tokenRejected ? 'step1.urlHintRelink'
        : ready ? (s.reused ? 'step1.urlHintRelink' : 'step1.urlHintReady')
          : 'step1.urlHint',
    );
  } else {
    oneTitle.textContent = tr('step1.title');
    guide.textContent = s.problem || tr(closed || local ? 'steps.guideClosed' : 'step1.idleDesc');
    guide.hidden = false;
  }

  // Step 2 confirm box
  const confirmBox = $('confirm');
  const confirmMode = pendingNow && !(s.approval && !['ambiguous', 'unknown'].includes(s.approval))
    ? (receipt ? 'linked' : 'pending')
    : '';
  renderConfirmBox(confirmBox, confirmMode, receipt, busy || s.approval === 'checking');

  if (stage2 && (approvalScrollPending || pendingStarted)) {
    confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    approvalScrollPending = false;
  }

  const approvalKey = ({
    checking: 'steps.authChecking',
    approved: 'steps.authApproved',
    duplicate: 'steps.authApproved',
    unknown: 'steps.authUnknown',
    ambiguous: 'steps.authAmbiguous',
    expired: 'steps.authExpired',
  })[s.approval];
  $('auth').textContent = s.pending && s.pending <= Date.now()
    ? tr('steps.authExpired')
    : approvalKey ? tr(approvalKey) : tr('step2.desc');

  // Main stage card visibility
  const showOne = stage0Idle || stage1Active || stage25 || (stage2 && stage2PeekConnect);
  const showTwo = stage2;
  $('setupSection').hidden = !showOne && !showTwo;
  $('one').hidden = !showOne;
  $('two').hidden = !showTwo;

  // Stage 3 dual-capsule workspace vs Stage 0 quiet local export
  $('workspaceTabs').hidden = !stage3;
  if ($('postCutDot')) $('postCutDot').hidden = !(appliedCount > 0);
  updateWorkspaceTabButtons();

  const hasMedia = (videoCount || 0) > 0 || (audioCount || 0) > 0;
  if (stage3) {
    $('localToolsLabel').hidden = true;
    $('threeCard').classList.remove('compact-tool-card');
    $('threeCard').hidden = workspaceTab !== 'precut';
    $('previewSheetBox').classList.remove('compact-tool-card');
    $('previewSheetBox').hidden = workspaceTab !== 'postcut';
  } else if (stage0Idle && ngrokReady && (!closed || retry)) {
    $('localToolsLabel').hidden = false;
    $('threeCard').classList.add('compact-tool-card');
    $('threeCard').hidden = !hasMedia;
    $('previewSheetBox').classList.add('compact-tool-card');
    $('previewSheetBox').hidden = false;
  } else {
    $('localToolsLabel').hidden = true;
    $('threeCard').classList.remove('compact-tool-card');
    $('threeCard').hidden = true;
    $('previewSheetBox').classList.remove('compact-tool-card');
    $('previewSheetBox').hidden = true;
  }

  // Contextual actionable banners (human-readable, zero jargon!)
  const waitingSubmitApproval = !!s.active && !!s.token && !!s.awaitingSubmit;
  $('submitApprovalAlert').hidden = !waitingSubmitApproval;

  const hasDcrError = !s.offline && !local && !s.token && !pendingNow && s.http?.register >= 400 && !!s.registerReason;
  const hasAuthError = !s.offline && !local && !s.token && !pendingNow && (!!s.authFailure || s.http?.authorize === 409);
  const showIssue = hasDcrError || hasAuthError || tokenRejected;
  $('issueBanner').hidden = !showIssue;
  if (showIssue) {
    $('issueBannerText').textContent = tr(
      hasDcrError ? 'banner.issueDcr'
        : hasAuthError ? 'banner.issueAuth'
          : 'banner.issueToken',
    );
  }

  const applied = autoApply && s.autoApply && s.autoApply.appliedCount > 0 ? s.autoApply : null;
  $('appliedBanner').hidden = !applied;
  $('desktop').hidden = !applied;
  $('desktop').disabled = !applied;
  if (applied) {
    $('appliedBannerText').textContent = applied.summary
      ? tr('banner.appliedWithSummary', { count: applied.appliedCount, summary: applied.summary })
      : tr('banner.applied', { count: applied.appliedCount });
  }
  if ($('goPostCutBtn')) $('goPostCutBtn').hidden = !stage3 || workspaceTab === 'postcut';

  // Legacy manual review banner (only when !autoApply and relevant)
  const canReview = local || (ready && continuous && ['pending', 'confirmed', 'applied'].includes(s.reviewStage));
  const showLocalReview = !autoApply && (canReview || (!pickerUrl && (ready || local)));
  $('localReviewBanner').hidden = !showLocalReview;
  $('editor').hidden = !showLocalReview;
  $('editor').disabled = pickerUrl ? !canReview : !(ready || local);

  // Undo button remains hidden in normal autoApply workbench (OpenFilm Desktop owns version history)
  $('undoAuto').hidden = true;
  $('undoAuto').disabled = true;

  // Collapsed Diagnostics Panel (formerly sidebar monitor)
  $('token').textContent = tr(local || closed ? 'monitor.disconnected' : s.token ? 'monitor.authorized' : 'monitor.waitingLabel');
  $('token').className = local || closed ? '' : s.token ? 'good' : '';
  const monitorToolsSynced = !!s.authenticatedList || hasAuthenticatedCall;
  $('toolsReady').textContent = tr(local || closed ? 'monitor.disconnected' : monitorToolsSynced ? 'monitor.synced' : s.token ? 'monitor.syncPending' : 'monitor.waitingLabel');
  $('toolsReady').className = local || closed ? '' : monitorToolsSynced ? 'good' : s.token ? 'warn' : '';
  $('connectionDetail').textContent = connectionDetail(s);
  $('connectionDetail').hidden = !$('connectionDetail').textContent;
  renderMonitorDiagnostic(s);

  for (const toolName of CORE_MCP_TOOLS) {
    const v = s.calls?.[toolName];
    if (toolName === 'submit_plan' && waitingSubmitApproval) {
      $(toolName).textContent = tr('monitor.allowInGemini');
      $(toolName).className = 'tool-state warn';
    } else {
      $(toolName).textContent = tr(({ ok: 'monitor.success', error: 'monitor.failed', rejected: 'monitor.rejected' })[v] ?? 'monitor.waitingLabel');
      $(toolName).className = 'tool-state' + (v === 'ok' ? ' good' : v === 'error' || v === 'rejected' ? ' warn' : '');
    }
  }
  for (const toolName of ON_DEMAND_MCP_TOOLS) {
    const el = $(toolName);
    if (!el) continue;
    const v = s.calls?.[toolName];
    el.textContent = tr(({ ok: 'monitor.success', error: 'monitor.failed', rejected: 'monitor.rejected' })[v] ?? 'monitor.onDemand');
    el.className = 'tool-state' + (v === 'ok' ? ' good' : v === 'error' || v === 'rejected' ? ' warn' : '');
  }
  const coreDone = CORE_MCP_TOOLS.filter((toolName) => s.calls?.[toolName] === 'ok').length;
  $('progress').textContent = s.offline ? tr('monitor.validatedLocally') : `${coreDone} / ${CORE_MCP_TOOLS.length}`;
  document.querySelector('.tools').hidden = document.querySelector('.checks').hidden = !!s.offline;
  $('submitPlanLabel').textContent = tr(autoApply ? 'monitor.push' : 'monitor.pending');

  let reviewText = '';
  if (applied) {
    const base = tr(applied.desktopPushed ? 'monitor.appliedPushed' : 'monitor.appliedLocal', { count: applied.appliedCount });
    reviewText = base + (applied.summary ? ` · ${applied.summary}` : '');
  } else if (autoApply) {
    reviewText = tr(({ failed: 'monitor.autoFailed', stale: 'monitor.autoStale' })[s.reviewStage] || 'monitor.autoIdle');
  } else {
    reviewText = tr(({
      pending: closed ? 'monitor.reviewPendingClosed' : canReview ? 'monitor.reviewPendingReady' : 'monitor.reviewPendingClosing',
      confirmed: 'monitor.reviewConfirmed',
      applied: 'monitor.reviewApplied',
      failed: 'monitor.reviewFailed',
      stale: 'monitor.reviewStale',
      discarded: 'monitor.reviewDiscarded',
    })[s.reviewStage] || 'monitor.reviewIdle');
  }
  $('reviewState').textContent = reviewText;
  if ($('localReviewText')) $('localReviewText').textContent = reviewText;

  renderKeyframes(s, stage3);
  renderPreviewSheet(s);
  renderNgrok(s);
  renderFlowchart(s, { stage2, stage25, stage3, appliedCount });
  const hasKfOutput = !s.keyframes?.running && !s.keyframes?.error && Array.isArray(s.keyframes?.files) && s.keyframes.files.length > 0;
  currentHelpChapter = !stage3
    ? 'connect'
    : waitingSubmitApproval
      ? 'edit'
      : workspaceTab === 'postcut'
        ? 'visual'
        : (hasKfOutput || appliedCount > 0) ? 'edit' : 'visual';
  if (!$('helpDrawer')?.hidden) highlightHelpChapter();
  maybeScheduleStarToast(s);
  $('quitWorkbench').disabled = false;
}

async function sync(action, value) {
  if (busy || quitting) return;
  const request = ++seq;
  if (action) {
    busy = true;
    if (action !== 'setLocale') showError();
    if (action === 'exportKeyframes' || action === 'openKeyframesDir') keyframeUiError = '';
  }
  try {
    const command = ['configureNgrokToken', 'importSystemNgrokToken'].includes(action) ? { action } : { action, run: state?.run, value };
    const r = await fetch(action ? '/control' : '/status', {
      method: action ? 'POST' : 'GET',
      headers: { 'x-local-key': key, 'content-type': 'application/json' },
      body: action ? JSON.stringify(command) : undefined,
      signal: AbortSignal.timeout(action === 'pastePlan' ? 30000 : 6500),
    });
    const s = await r.json();
    if (request !== seq) return;
    if (!r.ok) {
      const message = s.error || tr('ui.refreshPage');
      if (action === 'exportKeyframes' || action === 'openKeyframesDir') return showKeyframeError(message) || showError(s);
      return showError(s.errorCode ? s : message);
    }
    busy = false;
    render(s);
  } catch {
    if (request !== seq) return;
    const message = tr('ui.assistantOffline');
    if (action === 'exportKeyframes' || action === 'openKeyframesDir') showKeyframeError(message);
    else showError(message);
  } finally {
    if (action) busy = false;
  }
}

// Contact Modal & Post-Cut Star Toast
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

function isStarPromptDismissed() {
  try {
    return localStorage.getItem(starPromptStorageKey) === '1';
  } catch {
    return false;
  }
}

function dismissStarToast() {
  if (starToastTimer) {
    clearTimeout(starToastTimer);
    starToastTimer = null;
  }
  starToastShown = true;
  try {
    localStorage.setItem(starPromptStorageKey, '1');
  } catch {}
  const toast = $('starToast');
  if (toast) toast.hidden = true;
}

function maybeScheduleStarToast(s) {
  const toast = $('starToast');
  if (!toast || starToastShown || starToastTimer) return;
  if (!(s?.autoApply?.appliedCount > 0)) return;
  if (isStarPromptDismissed()) {
    starToastShown = true;
    return;
  }
  starToastTimer = setTimeout(() => {
    starToastTimer = null;
    if (isStarPromptDismissed()) {
      starToastShown = true;
      return;
    }
    starToastShown = true;
    toast.hidden = false;
  }, 800);
}

$('starToastAction')?.addEventListener('click', dismissStarToast);
$('starToastDismiss')?.addEventListener('click', dismissStarToast);
$('starToastClose')?.addEventListener('click', dismissStarToast);

// Guide Lightbox & Help Drawer controllers
function syncGuideImageAlts() {
  for (const btn of document.querySelectorAll('.guide-shot-btn[data-guide-caption-key]')) {
    const caption = tr(btn.dataset.guideCaptionKey);
    const img = btn.querySelector('.guide-thumb');
    if (img) img.alt = caption;
  }
  if (activeLightboxCaptionKey && $('guideLightbox') && !$('guideLightbox').hidden) {
    const caption = tr(activeLightboxCaptionKey);
    if ($('guideLightboxCaption')) $('guideLightboxCaption').textContent = caption;
    if ($('guideLightboxImg')) $('guideLightboxImg').alt = caption;
  }
}

function openGuideLightbox(btn) {
  const lightbox = $('guideLightbox');
  const img = $('guideLightboxImg');
  const captionEl = $('guideLightboxCaption');
  if (!lightbox || !img || !captionEl) return;
  const src = btn.dataset.guideSrc || '';
  if (!src) return;
  const captionKey = btn.dataset.guideCaptionKey || '';
  const caption = captionKey ? tr(captionKey) : '';
  lastLightboxTrigger = btn;
  activeLightboxCaptionKey = captionKey;
  img.src = src;
  img.alt = caption;
  captionEl.textContent = caption;
  lightbox.hidden = false;
  document.body.classList.add('lightbox-open');
  $('guideLightboxClose')?.focus();
}

function closeGuideLightbox() {
  const lightbox = $('guideLightbox');
  if (!lightbox || lightbox.hidden) return;
  lightbox.hidden = true;
  document.body.classList.remove('lightbox-open');
  $('guideLightboxImg')?.removeAttribute('src');
  activeLightboxCaptionKey = '';
  const trigger = lastLightboxTrigger;
  lastLightboxTrigger = null;
  if (trigger && trigger.isConnected) trigger.focus();
}

for (const btn of document.querySelectorAll('.guide-shot-btn')) {
  btn.addEventListener('click', () => openGuideLightbox(btn));
}
$('guideLightboxClose')?.addEventListener('click', closeGuideLightbox);
$('guideLightboxBackdrop')?.addEventListener('click', closeGuideLightbox);

function highlightHelpChapter() {
  for (const box of document.querySelectorAll('#helpDrawer .tut-box[data-help-chapter]')) {
    box.classList.toggle('is-current', box.dataset.helpChapter === currentHelpChapter);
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
  if ($('guideLightbox') && !$('guideLightbox').hidden) {
    closeGuideLightbox();
    return;
  }
  if ($('contactModal') && !$('contactModal').hidden) {
    setContactModalOpen(false);
    return;
  }
  if ($('helpDrawer') && !$('helpDrawer').hidden) setHelpDrawerOpen(false);
});

// Dual-capsule workspace tab switcher
for (const btn of document.querySelectorAll('[data-workspace-tab]')) {
  btn.addEventListener('click', () => {
    const next = btn.dataset.workspaceTab;
    if (!next || next === workspaceTab) return;
    workspaceTab = next;
    if (state) render(state);
    else updateWorkspaceTabButtons();
  });
}

// Applied banner shortcut to Post-Cut Review tab
$('goPostCutBtn')?.addEventListener('click', () => {
  workspaceTab = 'postcut';
  if (state) render(state);
  else updateWorkspaceTabButtons();
});

// Issue banner shortcut to expand troubleshooting & diagnostics
$('openTroubleshootBtn')?.addEventListener('click', () => {
  if ($('advancedPanel')) $('advancedPanel').open = true;
  if ($('manualOAuthBox')) $('manualOAuthBox').open = true;
  if ($('diagPanel')) $('diagPanel').open = true;
  $('advancedPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// Post-cut frame count capsule selector
for (const btn of document.querySelectorAll('[data-preview-frames]')) {
  btn.addEventListener('click', () => {
    const val = Number(btn.dataset.previewFrames);
    if (![6, 12, 24].includes(val)) return;
    previewFrames = val;
    updatePreviewFrameButtons();
  });
}

// Stage 2 lightweight toggle to peek back at Stage 1 connection details
$('backToConnectBtn')?.addEventListener('click', () => {
  stage2PeekConnect = !stage2PeekConnect;
  if (state) render(state);
});

// Language switcher
for (const btn of document.querySelectorAll('.lang-btn[data-locale]')) {
  btn.addEventListener('click', () => {
    const next = btn.dataset.locale;
    if (!next || busy || quitting || next === lang()) return;
    try { localStorage.setItem('openfilm.locale', next); } catch {}
    sync('setLocale', next);
  });
}

applyDomI18n(document, lang());
updateLocaleButtons(lang());
updatePreviewFrameButtons();
syncGuideImageAlts();

function triggerConnectOrStop() {
  if (!state) return;
  if (state.reviewStage === 'pending' && !confirm(tr('project.endPendingConfirm'))) return;
  if (state.active) return sync('stop');
  sync('connect', state.info.pickerUrl ? { previews: $('previews').checked, continuous: $('continuous').checked, autoApply: Boolean(state.info.autoApply) } : undefined);
}
$('toggle').onclick = triggerConnectOrStop;
$('step1ConnectBtn')?.addEventListener('click', triggerConnectOrStop);
$('continuous').onchange = () => render(state);
$('autoApply').onchange = () => render(state);
$('pastePlan').onclick = () => sync('pastePlan', $('planText').value);
$('submit').onclick = () => sync('redirect', $('redirect').value);
$('desktop').onclick = () => sync('openDesktop');
$('undoAuto').onclick = () => { if (confirm(tr('project.undoConfirm'))) sync('undoLast'); };
$('editor').onclick = () => sync('openEditor');
$('forget').onclick = () => { if (confirm(tr('project.forgetConfirm'))) sync('forget'); };

$('quitWorkbench')?.addEventListener('click', async () => {
  if (!state || quitting) return;
  if (!confirm(tr('picker.quitConfirm'))) return;
  quitting = true;
  seq++;
  for (const button of document.querySelectorAll('button')) button.disabled = true;
  $('status').textContent = tr('ui.quitBusy');
  try {
    const response = await fetch('/control', {
      method: 'POST',
      headers: { 'x-local-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'quitWorkbench', run: state.run }),
    });
    if (!response.ok) throw Error((await response.json()).error);
    $('status').textContent = tr('ui.quitRequested');
  } catch (error) {
    quitting = false;
    render(state);
    showError(error instanceof TypeError ? tr('ui.quitError') : error.message);
  }
});

$('downloadNgrok')?.addEventListener('click', () => sync('downloadNgrok'));
$('ngrokDomain')?.addEventListener('input', () => { ngrokDomainDirty = true; });
$('importSystemNgrokToken')?.addEventListener('click', () => sync('importSystemNgrokToken'));
$('saveNgrokDomain')?.addEventListener('click', () => sync('saveNgrokDomain', $('ngrokDomain').value.trim()));
$('openNgrokDashboard')?.addEventListener('click', () => sync('openNgrokDashboard'));
$('configureNgrokToken')?.addEventListener('click', () => sync('configureNgrokToken'));
$('forgetNgrokToken')?.addEventListener('click', () => {
  if (confirm(tr('ngrok.forgetTokenConfirm'))) sync('forgetNgrokToken');
});
$('exportPreviewSheet')?.addEventListener('click', () => {
  const count = [6, 12, 24].includes(previewFrames) ? previewFrames : 12;
  sync('exportPreviewSheet', { count });
});
$('openPreviewDir')?.addEventListener('click', () => sync('openPreviewDir'));

if ($('toggleKfOpts')) {
  $('toggleKfOpts').onclick = () => {
    const panel = $('kfOpts');
    panel.hidden = !panel.hidden;
    $('toggleKfOpts').setAttribute('aria-expanded', String(!panel.hidden));
    $('toggleKfOpts').textContent = tr(panel.hidden ? 'precut.optsBtn' : 'precut.optsCollapse');
  };
  for (const id of ['kfMinFrames', 'kfMaxFrames', 'kfInterval', 'kfAudio']) {
    $(id).addEventListener('input', updateKfSummary);
    $(id).addEventListener('change', updateKfSummary);
  }
  for (const btn of document.querySelectorAll('[data-kf-preset]')) {
    btn.onclick = () => {
      const [lo, hi, step] = btn.dataset.kfPreset.split(',');
      $('kfMinFrames').value = lo;
      $('kfMaxFrames').value = hi;
      $('kfInterval').value = step;
      updateKfSummary();
    };
  }
  $('exportKeyframes').onclick = () => sync('exportKeyframes', readKfForm());
  $('openKeyframesDir').onclick = () => sync('openKeyframesDir');
  updateKfSummary();
}

for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = async () => {
    const field = $(button.dataset.copy);
    const i18nKey = button.getAttribute('data-i18n');
    const fallbackLabel = button.textContent;
    try {
      await navigator.clipboard.writeText(field.value || field.textContent);
      button.classList.add('copied');
      button.textContent = tr('ui.copied');
      setTimeout(() => {
        button.classList.remove('copied');
        button.textContent = i18nKey ? tr(i18nKey) : fallbackLabel;
      }, 1400);
    } catch {
      if (field.select) { field.hidden = false; field.select(); }
      else {
        const det = field.closest('details');
        if (det) det.open = true;
        getSelection().selectAllChildren(field);
      }
      showError(tr('ui.copyFallback'));
    }
  };
}

async function poll() {
  await sync();
  setTimeout(poll, 1100);
}
poll();
