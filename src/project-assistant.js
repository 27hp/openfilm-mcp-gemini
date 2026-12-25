import { applyDomI18n, formatBytes, t } from '/i18n.js';

const $ = (id) => document.getElementById(id);
const key = document.querySelector('meta[name="local-key"]').content;
let state, busy = false, quitting = false, seq = 0;
let userToggledBindBox = false, keyframeUiError = '', approvalMode = '', approvalScrollPending = false;
let priorPendingNow = false, ngrokDomainDirty = false, lastSavedNgrokDomain;
let activeError = null;

const lang = () => document.documentElement.lang || 'en';
const tr = (k, params) => t(k, params, lang());
const approvalStorageKey = 'openfilm.pendingApproval';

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

function setBindSub(id, num, status) {
  const el = $(id);
  if (!el) return;
  el.className = 'bind-sub' + (status ? ' ' + status : '');
  const idx = el.querySelector('.bind-num');
  if (idx) idx.textContent = status === 'done' ? '✓' : String(num);
}

function renderFirstBindGuide(s) {
  const box = $('firstBindBox');
  const startBar = $('step1StartBar');
  if (!box) return;
  const phase = s.phase;
  const ready = phase === 'oauth_ready';
  const waiting = phase === 'awaiting_redirect';
  const local = phase === 'local_review';
  const reconnecting = phase === 'starting' && !!s.stored;
  const closed = !s.active && !!s.run;
  const retry = !!s.canReconnect;
  const anyToolCalled = Object.values(s.calls || {}).some((v) => v === 'ok');
  const appliedCount = (s.autoApply && s.autoApply.appliedCount) || (s.reviewStage === 'applied' ? 1 : 0);
  const toolsSynced = !!s.authenticatedList || anyToolCalled || appliedCount > 0;
  const fullyBound = (!!s.token && toolsSynced) || appliedCount > 0;
  const resumedReady = !!(s.resumed && s.token && ready && !s.pending);

  if (startBar) {
    const canStart = !s.offline && !s.active && !local && (!closed || retry);
    startBar.hidden = !canStart;
    if (canStart) {
      $('step1ConnectBtn').textContent = tr(retry ? 'project.reconnect' : 'project.connectNow');
      $('step1ConnectBtn').disabled = $('toggle').disabled || !!s.ngrok?.task?.running;
      if ($('step1RememberHint')) {
        $('step1RememberHint').textContent = tr($('continuous')?.checked ? 'steps.rememberHintChecked' : 'steps.rememberHintUnchecked');
      }
    }
  }
  if ($('devmodeSyncBox')) {
    $('devmodeSyncBox').hidden = !(ready && s.token && !toolsSynced);
  }
  if (s.offline || local) {
    box.hidden = true;
    return;
  }
  box.hidden = false;

  const tokenRejected = !s.token && (s.http?.token === 400 || s.http?.authenticatedRequest === 401);
  const needsRelink = !fullyBound && (tokenRejected || (!!s.reused && !s.token));
  const pendingNow = ready && !!s.pending && s.pending > Date.now();
  const connected = !!s.active && (!!s.url || waiting || ready || !!s.token);
  const registered = !!s.active && (ready || !!s.token) && !needsRelink;
  setBindSub('bindSub1', 1, connected || fullyBound ? 'done' : (!closed ? 'active' : ''));
  setBindSub('bindSub2', 2, registered || fullyBound ? 'done' : (waiting || needsRelink ? 'active' : ''));
  setBindSub('bindSub3', 3, fullyBound ? 'done' : (pendingNow || registered ? 'active' : ''));

  const badge = $('firstBindBadge');
  const summary = $('firstBindSummary');
  if (reconnecting) {
    badge.className = 'bind-badge active';
    badge.textContent = tr('steps.reconnecting');
    summary.textContent = tr('steps.guideReconnecting');
  } else if (resumedReady) {
    badge.className = 'bind-badge done';
    badge.textContent = tr('bind.badgeResumed');
    summary.textContent = tr('bind.summaryResumed');
  } else if (fullyBound) {
    badge.className = 'bind-badge done';
    badge.textContent = tr('bind.badgeDone');
    summary.textContent = tr('bind.summaryDone');
  } else if (s.token && !toolsSynced) {
    badge.className = 'bind-badge active';
    badge.textContent = tr('bind.badgeSync');
    summary.textContent = tr('bind.summarySync');
  } else if (ready && !s.token) {
    badge.className = 'bind-badge active';
    badge.textContent = tr(s.reused || tokenRejected ? 'bind.badgeRelink' : 'bind.badgeRegistered');
    summary.textContent = tr(tokenRejected ? 'bind.summaryTokenRejected' : s.reused ? 'bind.summaryRelink' : 'bind.summaryRegistered');
  } else if (waiting) {
    badge.className = 'bind-badge active';
    badge.textContent = tr('bind.badgeWaiting');
    summary.textContent = tr('bind.summaryWaiting');
  } else {
    badge.className = 'bind-badge';
    badge.textContent = tr('bind.badgeFirst');
    summary.textContent = tr('bind.summaryFirst');
  }

  if (!userToggledBindBox) {
    box.open = !fullyBound && !resumedReady && !reconnecting && !closed;
  }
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

function renderKeyframes(s) {
  const box = $('keyframeBox');
  if (!box) return;
  const hasMedia = (s.info?.videoCount || 0) > 0 || (s.info?.audioCount || 0) > 0;
  box.hidden = !hasMedia;
  if (!hasMedia) return;
  const kf = s.keyframes || {};
  const running = !!kf.running;
  const hasOutput = !running && Array.isArray(kf.files) && kf.files.length > 0 && !!kf.outDir;
  if (running || kf.error) keyframeUiError = '';
  $('exportKeyframes').disabled = running || busy;
  $('exportKeyframes').textContent = running
    ? (kf.total > 0 ? tr('keyframes.generatingProgress', { done: kf.done, total: kf.total }) : tr('keyframes.generating'))
    : hasOutput ? tr('keyframes.regenerate') : tr('keyframes.generateOpen');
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
        : tr('keyframes.tipDrag');
    statusEl.textContent = tr('keyframes.statusDone', { parts: parts.join(sep), tip });
    $('kfPathValue').value = kf.outDir;
    $('kfNoteValue').value = kf.note || '';
    $('openKeyframesDir').hidden = false;
    $('copyKfPath').hidden = false;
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
  const ready = info.ready !== undefined ? !!info.ready : s.ngrokReady !== false;
  pre.hidden = ready && !hasCredentialStatus;
  if (pre.hidden) return;
  const binOk = !!info.binaryReady;
  const credOk = !!info.credentialReady;
  $('downloadNgrok').hidden = binOk;
  $('downloadNgrok').disabled = !!task.running || busy || awaitingUser;
  $('ngrokBinaryStatus').textContent = binOk
    ? tr('ngrok.binReady')
    : task.running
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
  const tokenKey = ({
    awaiting_user: 'ngrok.tokenAwaiting',
    saved: 'ngrok.tokenSaved',
    cancelled: 'ngrok.tokenCancelled',
    error: 'ngrok.tokenError',
  })[credential.phase] || (credOk ? 'ngrok.tokenSaved' : 'ngrok.tokenPrompt');
  $('ngrokTokenStatus').textContent = tr(tokenKey);
  $('configureNgrokToken').disabled = !!task.running || busy || awaitingUser;
  $('forgetNgrokToken').hidden = !credOk;
  $('forgetNgrokToken').disabled = !!task.running || busy || awaitingUser;
  const error = credential.error || task.error;
  $('ngrokTaskError').hidden = !error;
  $('ngrokTaskError').textContent = error || '';
}

function renderPreviewSheet(s) {
  const box = $('previewSheetBox');
  if (!box) return;
  const p = s.preview || {};
  const running = !!p.running;
  const hasOutput = !running && !!p.outDir && !!p.file;
  $('exportPreviewSheet').disabled = running || busy;
  $('exportPreviewSheet').textContent = running
    ? tr('preview.exporting')
    : hasOutput ? tr('preview.reexport') : tr('preview.exportCurrent');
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
    statusEl.textContent = tr('preview.statusDone', { count: p.frameCount });
    $('previewNoteValue').value = p.note || '';
    $('openPreviewDir').hidden = false;
    $('copyPreviewNote').hidden = !p.note;
  } else {
    resBox.hidden = true;
  }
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
  const failure = (zh ? {
    client: '客户端 ID 不匹配',
    redirect: '回调地址与登记值不一致',
    pkce: '缺少 PKCE S256 参数',
    request: '授权参数不完整或不支持静默授权',
    synthetic: '连接器仍在请求测试权限，请使用工程连接器 OpenFilmCut。',
    scope: '权限范围不匹配',
    resource: 'MCP 地址不匹配',
  } : {
    client: 'Client ID mismatch',
    redirect: 'Redirect URI mismatch',
    pkce: 'Missing PKCE S256',
    request: 'Incomplete OAuth request',
    synthetic: 'Connector requested synthetic test scope; use OpenFilmCut.',
    scope: 'Scope mismatch',
    resource: 'Resource URL mismatch',
  })[s.authFailure];
  if (failure && !s.token && !s.pending) return (zh ? '授权未通过 · ' : 'Auth failed · ') + failure;
  const hint = !s.token && !s.pending && (http.authenticatedRequest === 401 || http.token === 400)
    ? (zh ? '令牌未通过验证，请在 Gemini 连接器详情检查是否需要重新关联。' : 'Token rejected; check connector settings in Gemini.')
    : '';
  return [s.reason === 'timeout' ? (zh ? '本轮已超时。' : 'Session timed out.') : '', ...details, catalog, hint].filter(Boolean).join(' · ');
}

function tutorialPromptFor(info) {
  if (lang() !== 'zh-CN') {
    return `You are the editor and motion-graphics executor for the OpenFilm project "${info.name}". Call @OpenFilmCut directly to create a playable cut instead of only giving text suggestions.

1. Call get_project_summary to inspect assets, inline tracks, rev, and supported capabilities (built-in transitions, text titles, CC0 SFX/music library, and custom HTML/Canvas page effects).
2. Call get_visual_preview (or use my uploaded HD keyframes/audio) to pick clean in/out points with fit: "cover".
3. Cut a rhythmic ~15-20s edit with matching transitions, titles, SFX/music, or custom HTML/Canvas motion graphics (op: "page").
4. Run validate_plan and fix any errors until ok is true.
5. Call submit_plan once to apply in place and push directly to OpenFilm Desktop.
6. Summarize the shots, timing, transitions/effects, and total duration.`;
  }
  return `你是当前 OpenFilm 工程「${info.name}」的剪辑与动效执行器。请直接调用 @OpenFilmCut 原地完成一版可播放成片，不要只给文字建议。

1. 调用 get_project_summary 读取当前工程素材、内联时间线 tracks、版本 rev 与支持能力（内置转场、text 标题、内置音效配乐库与 page 自定义 HTML/Canvas 动效）。
2. 按需调用 get_visual_preview（或结合我上传的高清关键帧拼图/音频波形）挑选最佳入出点，避开黑屏、糊帧与片尾水印；画面统一使用 fit: "cover"。
3. 编排约 15~20 秒成片节奏，搭配合适转场、标题、音效/配乐或自定义 HTML/Canvas 动效层（op: "page"）。
4. 调用 validate_plan 预检；若报错请自行修正直到 ok 为 true。
5. 预检通过后调用 submit_plan 原地写入并直推 OpenFilm 桌面版。
6. 完成后简述镜头入出点、转场/动效设计与成片总时长。`;
}

function setFlowNode(id, num, status) {
  const el = $(id);
  if (!el) return;
  el.className = 'flow-node' + (status ? ' ' + status : '');
  const idx = el.querySelector('.flow-idx');
  if (idx) idx.textContent = status === 'done' ? '✓' : String(num);
}

function renderFlowchart(s) {
  if (!$('flowBanner')) return;
  $('flowBanner').hidden = !!s.offline;
  if (s.offline) return;
  const appliedCount = (s.autoApply && s.autoApply.appliedCount) || (s.reviewStage === 'applied' ? 1 : 0);
  const anyToolCalled = Object.values(s.calls || {}).some((v) => v && v !== 'waiting');
  const toolsSynced = !!s.authenticatedList || anyToolCalled || appliedCount > 0;
  const step2Done = (!!s.active && !!s.token && toolsSynced) || appliedCount > 0;
  const step3Done = Boolean((s.keyframes?.files?.length > 0) || anyToolCalled || appliedCount > 0);
  const step4Active = Boolean(s.active && s.token && (s.awaitingSubmit || (anyToolCalled && appliedCount === 0)));
  const step4Done = appliedCount > 0 && !s.awaitingSubmit;
  const step5Done = appliedCount > 0;

  setFlowNode('flowStep1', 1, 'done');
  setFlowNode('flowStep2', 2, step2Done ? 'done' : 'active');
  setFlowNode('flowStep3', 3, step3Done ? 'done' : step2Done ? 'active' : '');
  setFlowNode('flowStep4', 4, step4Active ? 'active' : step4Done ? 'done' : '');
  setFlowNode('flowStep5', 5, step5Done ? (s.awaitingSubmit ? 'active' : 'done') : '');

  const hint = $('flowHint');
  if (!hint) return;
  if (s.awaitingSubmit) hint.textContent = tr('flow.hintSubmit');
  else if (appliedCount > 0) hint.textContent = tr('flow.hintApplied', { count: appliedCount });
  else if (s.phase === 'starting' && s.stored) hint.textContent = tr('steps.guideReconnecting');
  else if (!s.active) hint.textContent = tr('flow.hintConnect');
  else if (!s.token) hint.textContent = tr('flow.hintAuth');
  else if (!toolsSynced) hint.textContent = tr('flow.hintSync');
  else if (!(s.keyframes?.files?.length) && !anyToolCalled) hint.textContent = tr('flow.hintVisual');
  else hint.textContent = tr('flow.hintReady');
}

function promptFor(info) {
  return `请作为剪辑师对「${info.name}」大胆重剪，做一版和原片明显不同的成片。先调用 get_project_summary（已含 tracks 与 rev）并按需调用 get_visual_preview 看画面，编排清晰节奏与声音，validate_plan 预检通过后用 submit_plan 提交。`;
}

function renderConfirmBox(confirmBox, mode, receipt, disabled) {
  const renderKey = `${mode}:${lang()}`;
  if (approvalMode !== renderKey) {
    confirmBox.replaceChildren();
    if (mode) {
      const message = document.createElement('p');
      message.textContent = tr(mode === 'linked' ? 'steps.confirmLinkedMsg' : 'steps.confirmPendingMsg');
      const button = document.createElement('button');
      button.type = 'button';
      button.id = mode === 'linked' ? 'approve' : 'approvePending';
      button.className = 'btn-primary';
      button.textContent = tr('steps.approveLocally');
      confirmBox.append(message, button);
      if (mode === 'pending') {
        const hint = document.createElement('small');
        hint.textContent = tr('steps.confirmPendingHint');
        confirmBox.append(hint);
      }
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
    if ($('tutorialPromptText')) $('tutorialPromptText').value = tutorialPromptFor(s.info);
  }
  if (s.errorCode || s.error) {
    showError({ error: s.error, errorCode: s.errorCode, errorParams: s.errorParams });
  } else if (activeError) {
    renderActiveError();
  }

  const { name, stage, duration, trackCount, clipCount, videoCount, audioCount, pickerUrl } = s.info;
  $('title').textContent = tr('project.header', { name });
  const meta = [
    tr('project.resolution', { width: stage.w, height: stage.h }),
    tr('project.duration', { count: duration }),
    tr('project.tracks', { count: trackCount }),
    tr('project.clips', { count: clipCount }),
  ];
  if (pickerUrl) {
    meta.push(tr('project.videos', { count: videoCount }));
    if (audioCount) meta.push(tr('project.audio', { count: audioCount }));
  }
  $('meta').textContent = meta.join(' · ');
  document.querySelector('#three h2').textContent = tr(pickerUrl ? 'steps.editCurrent' : 'steps.edit');
  $('toggleKfOpts').textContent = tr($('kfOpts').hidden ? 'keyframes.adjust' : 'keyframes.collapse');

  if (first) {
    if (!pickerUrl) $('prompt').textContent = promptFor(s.info);
    if (pickerUrl) {
      $('picker').hidden = false;
      $('back').href = pickerUrl;
      $('autoApplyOption').hidden = true;
      $('autoApply').checked = !!s.info.autoApply;
      $('previewOption').hidden = !videoCount;
      $('previews').checked = s.info.previews;
      $('copyPrompt').hidden = $('promptDetails').hidden = true;
    }
  }

  const phase = s.phase, ready = phase === 'oauth_ready', local = phase === 'local_review', waiting = phase === 'awaiting_redirect';
  const reconnecting = phase === 'starting' && !!s.stored;
  const closed = !s.active && !!s.run;
  const hasAuthenticatedCall = Object.values(s.calls ?? {}).some((result) => result === 'ok');
  const needsSync = ready && s.token && !s.authenticatedList && !s.reused && !hasAuthenticatedCall;
  const retry = s.canReconnect;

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
  if ($('forgetBox')) $('forgetBox').hidden = $('forget').hidden;
  $('previews').disabled = locked;

  const continuous = $('continuous').checked;
  const autoApply = !!pickerUrl && !!s.info.autoApply;
  $('window').hidden = locked && (!continuous || closed);
  $('window').textContent = tr(continuous ? 'project.windowContinuous' : 'project.windowSingle');

  $('scopeTitle').textContent = tr(continuous ? 'scope.titleContinuous' : 'scope.titleSingle');
  $('scopeNotice').textContent = tr(autoApply
    ? (continuous ? 'scope.noticeAutoContinuous' : 'scope.noticeAutoSingle')
    : (continuous ? 'scope.noticeReviewContinuous' : 'scope.noticeReviewSingle'));

  if ($('previews').disabled) $('previews').checked = s.info.previews;
  $('previewNotice').textContent = !$('previews').checked
    ? tr('scope.previewOff')
    : (!s.run || retry || s.previewCount == null)
      ? tr('scope.previewReady')
      : tr('scope.previewCount', { done: s.previewCount, total: Math.min(6, videoCount) });

  $('threeGuide').textContent = pickerUrl
    ? (needsSync
      ? tr('steps.syncHint')
      : ready && s.token
        ? tr(autoApply ? 'steps.editReadyAuto' : 'steps.editReadyReview')
        : tr('steps.editWaitAuth'))
    : (needsSync ? tr('steps.syncHint') : tr('steps.editDefault'));

  $('one').hidden = $('two').hidden = !!s.offline;
  const statusEl = $('status');
  statusEl.textContent = tr(local ? 'ui.status.localReview' : closed ? 'ui.status.closed' : ready
    ? (s.token ? 'ui.status.authorized' : 'ui.status.awaitingAuthorization')
    : waiting ? 'ui.status.awaitingCallback'
      : reconnecting ? 'steps.reconnecting'
        : s.active ? 'ui.status.connecting' : 'ui.status.ready');
  statusEl.className = 'pill' + (
    ready && s.token ? ' good'
      : waiting || (ready && !s.token) || local ? ' warn'
        : s.active ? ' active' : ''
  );

  $('toggle').textContent = tr(retry ? 'project.reconnect' : closed ? 'project.ended' : local ? 'project.endReview' : s.active ? 'steps.disconnect' : 'project.connect');
  $('toggle').disabled = (closed && !retry) || phase === 'closing' || busy || (!s.active && s.ngrok?.credential?.phase === 'awaiting_user');
  $('toggle').className = s.active ? 'stop' : 'btn-primary';

  const n = Math.max(0, Math.ceil((s.expires - Date.now()) / 1000));
  $('time').textContent = s.expires
    ? (local ? (lang() === 'zh-CN' ? '待审剩余 ' : 'Review ') : '') + [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, '0')).join(':')
    : '';

  $('setup').hidden = !s.url || s.token;
  $('callback').hidden = !waiting;
  $('url').value = s.url || '';
  const root = /^https:\/\/[a-z0-9-]+\.ngrok-free\.(?:dev|app)\/project\/mcp$/.test(s.url || '') ? new URL('/', s.url).href : '';
  $('ngrokWarmup').hidden = !root;
  if (root) $('ngrokRoot').href = root;
  else $('ngrokRoot').removeAttribute('href');
  $('connect').href = 'https://gemini.google.com/customize/connectors';

  const tokenRejected = !s.token && (s.http?.token === 400 || s.http?.authenticatedRequest === 401);
  document.querySelector('#one h2').textContent = tr(
    reconnecting ? 'steps.reconnecting'
      : s.resumed && s.token ? 'steps.connected'
        : (s.reused || tokenRejected) ? 'steps.relink'
          : 'steps.connectProject',
  );
  $('guide').textContent = s.problem || (closed || local
    ? tr('steps.guideClosed')
    : reconnecting
      ? tr('steps.guideReconnecting')
      : needsSync
        ? tr('steps.syncHint')
        : s.token
          ? tr('steps.guideAuthorized')
          : tokenRejected
            ? tr('steps.guideTokenRejected')
            : ready
              ? tr(s.reused ? 'steps.guideReused' : 'steps.guideReadyCallback')
              : waiting
                ? tr('steps.guideWaiting')
                : tr(continuous ? 'steps.guideIdleContinuous' : autoApply ? 'steps.guideIdleAuto' : 'steps.guideIdleSingle'));

  const pendingNow = ready && s.pending && s.pending > Date.now();
  const receipt = pendingReceipt();
  if (['approved', 'duplicate', 'expired', 'closed'].includes(s.approval) || local || closed || (s.pending && s.pending <= Date.now())) clearPendingReceipt();
  const pendingStarted = !!pendingNow && !priorPendingNow;
  priorPendingNow = !!pendingNow;
  const confirmBox = $('confirm');
  const confirmMode = pendingNow && !(s.approval && !['ambiguous', 'unknown'].includes(s.approval))
    ? (receipt ? 'linked' : 'pending')
    : '';
  renderConfirmBox(confirmBox, confirmMode, receipt, busy || s.approval === 'checking');

  const bindingComplete = !!s.token && (!!s.authenticatedList || hasAuthenticatedCall || s.reviewStage === 'applied');
  if (pendingNow && !bindingComplete && (approvalScrollPending || pendingStarted)) {
    $('firstBindBox').open = false;
    userToggledBindBox = true;
    confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    approvalScrollPending = false;
  }

  // Visual step state styling
  $('one').className = 'step' + (s.token ? ' done' : s.active ? ' current' : '');
  $('two').className = 'step' + (s.token ? ' done' : pendingNow ? ' current' : '');
  $('three').className = 'step' + (s.token ? ' current' : '');

  const approvalKey = ({
    checking: 'steps.authChecking',
    approved: 'steps.authApproved',
    duplicate: 'steps.authApproved',
    unknown: 'steps.authUnknown',
    ambiguous: 'steps.authAmbiguous',
    expired: 'steps.authExpired',
  })[s.approval];
  $('auth').textContent = needsSync
    ? tr('steps.syncHint')
    : s.token
      ? tr('steps.authSuccess')
      : s.pending && s.pending <= Date.now()
        ? tr('steps.authExpired')
        : tr(approvalKey || 'steps.authPrompt');

  if (s.reused) {
    if (s.token) {
      $('auth').textContent = needsSync
        ? tr('steps.syncHint')
        : tr(continuous ? 'steps.authReusedContinuous' : autoApply ? 'steps.authReusedAuto' : 'steps.authReusedSingle');
    } else if (!s.pending && !s.approval && !closed) {
      $('auth').textContent = tr('steps.authReusedWait');
    }
  }
  if (waiting) $('auth').textContent = tr('steps.waitingConnection');
  if (pendingNow && !s.approval) $('auth').textContent = tr('steps.confirming');
  if (closed || local) $('auth').textContent = tr('steps.connectionClosed');
  if (s.resumed && s.token && ready && !s.pending && !s.problem) {
    $('guide').textContent = tr('steps.guideResumed');
    $('auth').textContent = tr('steps.localAccess');
  }
  if (s.cacheFailed && s.token && !closed && !local) $('guide').textContent = tr('steps.guideCacheFailed');

  // Auto-hide step 2 noise while auto-reconnecting or once 30-day resumed auth is active & synced (keep #one compact)
  $('two').hidden = !!s.offline || (reconnecting && !s.pending) || (!!s.resumed && !!s.token && !s.pending && !needsSync);

  // Monitor sidebar
  $('token').textContent = tr(local || closed ? 'monitor.disconnected' : s.token ? 'monitor.authorized' : 'monitor.waitingLabel');
  $('token').className = local || closed ? '' : s.token ? 'good' : '';
  const toolsSynced = !!s.authenticatedList || hasAuthenticatedCall;
  $('toolsReady').textContent = tr(local || closed ? 'monitor.disconnected' : toolsSynced ? 'monitor.synced' : s.token ? 'monitor.syncPending' : 'monitor.waitingLabel');
  $('toolsReady').className = local || closed ? '' : toolsSynced ? 'good' : s.token ? 'warn' : '';
  $('connectionDetail').textContent = connectionDetail(s);
  $('connectionDetail').hidden = !$('connectionDetail').textContent;

  const waitingSubmitApproval = !!s.active && !!s.token && !!s.awaitingSubmit;
  for (const toolName of ['get_project_summary', 'get_timeline', 'validate_plan', 'submit_plan']) {
    const v = s.calls[toolName];
    if (toolName === 'submit_plan' && waitingSubmitApproval) {
      $(toolName).textContent = tr('monitor.allowInGemini');
      $(toolName).className = 'tool-state warn';
    } else {
      $(toolName).textContent = tr(({ ok: 'monitor.success', error: 'monitor.failed', rejected: 'monitor.rejected' })[v] ?? 'monitor.waitingLabel');
      $(toolName).className = 'tool-state' + (v === 'ok' ? ' good' : v === 'error' || v === 'rejected' ? ' warn' : '');
    }
  }
  if ($('get_visual_preview')) {
    const vp = s.calls?.get_visual_preview;
    $('get_visual_preview').textContent = tr(({ ok: 'monitor.success', error: 'monitor.failed', rejected: 'monitor.rejected' })[vp] ?? 'monitor.onDemand');
    $('get_visual_preview').className = 'tool-state' + (vp === 'ok' ? ' good' : vp === 'error' || vp === 'rejected' ? ' warn' : '');
  }
  if ($('submitApprovalAlert')) $('submitApprovalAlert').hidden = !waitingSubmitApproval;
  if ($('submitGuide')) $('submitGuide').hidden = !!s.offline;
  $('progress').textContent = s.offline ? tr('monitor.validatedLocally') : Object.values(s.calls).filter((v) => v === 'ok').length + ' / 4';
  document.querySelector('.tools').hidden = document.querySelector('.checks').hidden = !!s.offline;
  $('submitPlanLabel').textContent = tr(autoApply ? 'monitor.push' : 'monitor.pending');

  const canReview = local || (ready && continuous && ['pending', 'confirmed', 'applied'].includes(s.reviewStage));
  const applied = autoApply && s.autoApply && s.autoApply.appliedCount > 0 ? s.autoApply : null;
  $('desktop').hidden = !applied;
  $('desktop').disabled = !applied;
  // Normal project workbench (`autoApply`) delegates undo/version history to OpenFilm Desktop.
  $('undoAuto').hidden = true;
  $('undoAuto').disabled = true;
  $('editor').hidden = autoApply;
  $('editor').textContent = tr('project.openEditor');
  $('editor').disabled = pickerUrl ? !canReview : !(ready || local);

  if (applied) {
    const base = tr(applied.desktopPushed ? 'monitor.appliedPushed' : 'monitor.appliedLocal', { count: applied.appliedCount });
    $('reviewState').textContent = base + (applied.summary ? ` · ${applied.summary}` : '');
  } else if (autoApply) {
    $('reviewState').textContent = tr(({ failed: 'monitor.autoFailed', stale: 'monitor.autoStale' })[s.reviewStage] || 'monitor.autoIdle');
  } else {
    $('reviewState').textContent = tr(({
      pending: closed ? 'monitor.reviewPendingClosed' : canReview ? 'monitor.reviewPendingReady' : 'monitor.reviewPendingClosing',
      confirmed: 'monitor.reviewConfirmed',
      applied: 'monitor.reviewApplied',
      failed: 'monitor.reviewFailed',
      stale: 'monitor.reviewStale',
      discarded: 'monitor.reviewDiscarded',
    })[s.reviewStage] || 'monitor.reviewIdle');
  }

  renderKeyframes(s);
  renderPreviewSheet(s);
  renderNgrok(s);
  renderFirstBindGuide(s);
  renderFlowchart(s);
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

// Help Drawer controller
function setHelpDrawerOpen(open) {
  $('helpDrawer').hidden = !open;
  $('helpBackdrop').hidden = !open;
  $('navTutorialBtn')?.setAttribute('aria-expanded', String(open));
  $('toggleTutorial')?.setAttribute('aria-expanded', String(open));
  if (open) $('closeHelpBtn')?.focus();
}
$('navTutorialBtn')?.addEventListener('click', () => setHelpDrawerOpen($('helpDrawer').hidden));
$('toggleTutorial')?.addEventListener('click', () => setHelpDrawerOpen($('helpDrawer').hidden));
$('closeHelpBtn')?.addEventListener('click', () => setHelpDrawerOpen(false));
$('helpBackdrop')?.addEventListener('click', () => setHelpDrawerOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('helpDrawer').hidden) setHelpDrawerOpen(false);
});

// Language switcher (zero-refresh + localStorage + live error re-translation)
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

$('toggle').onclick = () => {
  if (state.reviewStage === 'pending' && !confirm(tr('project.endPendingConfirm'))) return;
  if (state.active) return sync('stop');
  sync('connect', state.info.pickerUrl ? { previews: $('previews').checked, continuous: $('continuous').checked, autoApply: Boolean(state.info.autoApply) } : undefined);
};
$('step1ConnectBtn')?.addEventListener('click', () => $('toggle').click());
$('firstBindBox')?.querySelector('summary')?.addEventListener('click', () => { userToggledBindBox = true; });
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
$('exportPreviewSheet')?.addEventListener('click', () => sync('exportPreviewSheet', { count: 12 }));
$('openPreviewDir')?.addEventListener('click', () => sync('openPreviewDir'));

if ($('toggleKfOpts')) {
  $('toggleKfOpts').onclick = () => {
    const panel = $('kfOpts');
    panel.hidden = !panel.hidden;
    $('toggleKfOpts').setAttribute('aria-expanded', String(!panel.hidden));
    $('toggleKfOpts').textContent = tr(panel.hidden ? 'keyframes.adjust' : 'keyframes.collapse');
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
