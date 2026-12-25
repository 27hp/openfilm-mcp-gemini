import { applyDomI18n, t } from '/i18n.js';

const $=id=>document.getElementById(id);
const key=document.querySelector('meta[name="local-key"]').content;
const defaultThreeHtml=document.querySelector('#three p').innerHTML;
const syncHint='授权已通过，但尚未收到 Gemini 同步工具列表。若是重新连接已有 OpenFilmCut，请到 Developer Mode（gemini.google.com/devmode）→ Tool schemas 点 Sync schema，确认工具同步变为「已同步」后再到新对话用 @OpenFilmCut 发起剪辑。';
let state, busy=false, quitting=false, seq=0, userToggledBindBox=false, keyframeUiError='', approvalMode='', approvalScrollPending=false, priorPendingNow=false, ngrokDomainDirty=false, lastSavedNgrokDomain;
const tr = (key, params) => t(key, params, document.documentElement.lang);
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
function showError(text='') { $('error').hidden=!text; $('error').textContent=text; }
function showKeyframeError(text='') {
  if (!text || !$('kfResult') || !$('kfStatus')) return false;
  keyframeUiError = text;
  $('kfResult').hidden = false;
  $('kfStatus').className = 'kf-status warn';
  $('kfStatus').textContent = text;
  for (const id of ['openKeyframesDir', 'copyKfPath', 'copyKfNote']) $(id).hidden = true;
  return true;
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
  const closed = !s.active && !!s.run;
  const retry = !!s.canReconnect;
  const anyToolCalled = Object.values(s.calls || {}).some((v) => v === 'ok');
  const appliedCount = (s.autoApply && s.autoApply.appliedCount) || (s.reviewStage === 'applied' ? 1 : 0);
  const toolsSynced = !!s.authenticatedList || anyToolCalled || appliedCount > 0;
  const fullyBound = (!!s.token && toolsSynced) || appliedCount > 0;

  if (startBar) {
    const canStart = !s.offline && !s.active && !local && (!closed || retry);
    startBar.hidden = !canStart;
    if (canStart) {
      $('step1ConnectBtn').textContent = retry ? '立即重新连接' : '立即开启本次连接';
      $('step1ConnectBtn').disabled = $('toggle').disabled || !!s.ngrok?.task?.running;
      if ($('step1RememberHint')) {
        $('step1RememberHint').textContent = $('continuous')?.checked
          ? '✓ 已勾选记住本机 Gemini 授权（授权有效期内切换工程无需重连）'
          : '建议先勾选上方「记住本机 Gemini 授权」（授权有效期内切换工程无需重连）';
      }
    }
  }
  if ($('devmodeSyncBox')) {
    $('devmodeSyncBox').hidden = !(ready && s.token && !s.resumed && !s.authenticatedList && !anyToolCalled);
  }
  if (s.offline || local) {
    box.hidden = true;
    return;
  }
  box.hidden = false;

  const connected = !!s.active && (!!s.url || waiting || ready || !!s.token);
  const registered = !!s.active && (ready || !!s.token);
  setBindSub('bindSub1', 1, connected || fullyBound ? 'done' : (!closed ? 'active' : ''));
  setBindSub('bindSub2', 2, registered || fullyBound ? 'done' : (waiting ? 'active' : ''));
  setBindSub('bindSub3', 3, fullyBound ? 'done' : (registered ? 'active' : ''));

  const badge = $('firstBindBadge');
  const summary = $('firstBindSummary');
  if (s.resumed && s.token && ready && !s.pending) {
    badge.className = 'bind-badge done';
    badge.textContent = '已复用授权';
    summary.textContent = '直接在 Gemini 用 @OpenFilmCut 继续剪辑';
  } else if (fullyBound) {
    badge.className = 'bind-badge done';
    badge.textContent = '已完成绑定';
    summary.textContent = '@OpenFilmCut 已授权并同步就绪（点击可查看首次绑定或切换工程说明）';
  } else if (s.token && !toolsSynced) {
    badge.className = 'bind-badge active';
    badge.textContent = '还差最后半步';
    summary.textContent = '授权已通过 · 请点下方链接到 Developer Mode 执行一次 Sync schema 同步工具';
  } else if (ready && !s.token) {
    badge.className = 'bind-badge active';
    badge.textContent = s.reused ? '重新关联步骤' : '自动注册已完成';
    summary.textContent = s.reused
      ? '重新关联 OpenFilmCut 后，在等待页点「到本机工作台确认工程授权」打开本机页面后，点击一次「确认本次 Gemini 工程授权」按钮完成授权'
      : '在等待页点「到本机工作台确认工程授权」打开本机页面后，点击一次「确认本次 Gemini 工程授权」按钮完成授权，再回 Gemini 保存为 OpenFilmCut';
  } else if (waiting) {
    badge.className = 'bind-badge active';
    badge.textContent = '绑定第 2 步';
    summary.textContent = '复制下方 MCP Server URL 粘贴到 Gemini「MCP 服务器网址」，直接点「下一个 / Next」自动完成注册';
  } else {
    badge.className = 'bind-badge';
    badge.textContent = '首次绑定 · 自动注册';
    summary.textContent = '第一次绑定 @OpenFilmCut 只需 3 步（无需填客户端 ID 和回调，勾选记住后 30 天免重绑）';
  }

  if (!userToggledBindBox) {
    box.open = !fullyBound && !s.reused && !closed;
  }
}
const AUDIO_LABELS = {
  waveform: '拼图带波形',
  waveform_bgm: '波形 + 导出音乐(.mp3)',
  waveform_all: '波形 + 提取全部原声与音乐(.mp3)',
  audio_only: '仅提取音频与波形',
  none: '纯画面不抽音频',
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
    ? '不抽视频画面'
    : minFrames === maxFrames
      ? `固定 ${maxFrames} 帧`
      : `${minFrames}～${maxFrames} 帧（每 ${intervalSec}s 1帧）`;
  $('kfSummary').textContent = `${framePart} · ${AUDIO_LABELS[audioMode] || AUDIO_LABELS.waveform}`;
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
    : hasOutput
      ? tr('keyframes.regenerate')
      : tr('keyframes.generateOpen');
  for (const id of ['kfMinFrames', 'kfMaxFrames', 'kfInterval', 'kfAudio']) $(id).disabled = running;
  for (const btn of document.querySelectorAll('[data-kf-preset]')) btn.disabled = running;
  const resBox = $('kfResult');
  const statusEl = $('kfStatus');
  if (running) {
    resBox.hidden = false;
    statusEl.className = 'kf-status';
    statusEl.textContent = kf.total > 0
      ? `正在处理素材 ${kf.done} / ${kf.total}，完成后将自动打开文件夹…`
      : '正在准备抽帧与音频…';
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
    if (kf.imageCount > 0) parts.push(`${kf.imageCount} 张拼图/波形图` + (kf.totalFrames > 0 ? `（共 ${kf.totalFrames} 帧）` : ''));
    if (kf.audioCount > 0) parts.push(`${kf.audioCount} 个音频 (.mp3)`);
    const quotaTip = kf.packed
      ? ` · 已自动合并为 ${kf.imageCount} 张拼图以适配 Gemini 10 附件上限` +
        (kf.droppedCount ? `（超出上限的 ${kf.droppedCount} 个音频已省略，详见附图说明）` : '') + '，可直接全选拖入'
      : kf.files.length > 10
        ? ` · 共 ${kf.files.length} 个文件（Gemini 网页单次上限 10 个附件，建议分批拖入）`
        : ' · 在弹出文件夹中按 Ctrl+A 全选即可拖入 Gemini';
    statusEl.textContent = '已生成 ' + parts.join('、') + quotaTip;
    $('kfPathValue').value = kf.outDir;
    $('kfNoteValue').value = kf.note || '';
    $('openKeyframesDir').hidden = false;
    $('copyKfPath').hidden = false;
    $('copyKfNote').hidden = !kf.note;
  } else {
    resBox.hidden = true;
  }
}
function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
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
  }
  if (domainInput) domainInput.disabled = !!s.active || !!info.task?.running;
  if ($('saveNgrokDomain')) $('saveNgrokDomain').disabled = !!s.active || !!info.task?.running || busy;
  if ($('ngrokDomainHint')) $('ngrokDomainHint').textContent = s.ngrokDomain ? '固定域名已启用，Gemini 中只需绑定一次 OpenFilmCut。' : '保存后连接会自动使用该域名，Gemini 连接器只需绑定一次。';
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
    ? '✓ 官方 ngrok 已下载并通过校验'
    : task.running
      ? (task.phase === 'verify' ? '正在校验官方数字签名与 SHA-256…' : task.phase === 'extract' ? '正在解压安装…' : '正在下载官方 ngrok…')
      : '尚未安装或校验官方 ngrok';
  $('ngrokProgressBox').hidden = !task.running;
  if (task.running) {
    const percent = Number.isFinite(task.percent) ? task.percent : null;
    $('ngrokProgressBar').style.width = percent !== null ? Math.min(100, percent) + '%' : '35%';
    $('ngrokProgressText').textContent = percent !== null
      ? `已下载 ${percent}%` + (task.total ? `（${formatSize(task.received)} / ${formatSize(task.total)}）` : '')
      : '正在下载…';
  }
  const canImport = info.systemConfigDetected && !credOk;
  $('ngrokTokenRow').hidden = !binOk && !hasCredentialStatus && !canImport;
  $('importSystemNgrokToken').hidden = !canImport;
  $('importSystemNgrokToken').disabled = busy || awaitingUser;
  const tokenStatus = ({
    awaiting_user: '等待你在本机安全输入框保存或取消。',
    saved: '本次 Authtoken 已加密保存到系统安全存储。',
    cancelled: '已取消。本次未保存 Authtoken。',
    error: '本次 Authtoken 配置未完成。',
  })[credential.phase] || (credOk
    ? 'Authtoken 已加密保存到系统安全存储。'
    : '请接管并在本机安全输入框保存 Authtoken。');
  if ($('ngrokTokenStatus').textContent !== tokenStatus) $('ngrokTokenStatus').textContent = tokenStatus;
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
    ? '正在合成并抽取成片画面…'
    : hasOutput ? '重新导出当前成片画面拼图' : '导出当前成片画面拼图';
  const resBox = $('previewSheetResult');
  const statusEl = $('previewSheetStatus');
  if (running) {
    resBox.hidden = false;
    statusEl.className = 'kf-status';
    statusEl.textContent = '正在用 OpenFilm 渲染当前时间线的成片画面（含标题、转场、动效与混音波形），完成后自动打开文件夹…';
    $('openPreviewDir').hidden = $('copyPreviewNote').hidden = true;
  } else if (p.error) {
    resBox.hidden = false;
    statusEl.className = 'kf-status warn';
    statusEl.textContent = p.error;
    $('openPreviewDir').hidden = $('copyPreviewNote').hidden = true;
  } else if (hasOutput) {
    resBox.hidden = false;
    statusEl.className = 'kf-status good';
    statusEl.textContent = `已导出当前成片画面拼图（${p.frameCount} 帧，含时间轴秒数与混音波形） · 拖入 Gemini 对话即可让 AI 对照成片审片自检`;
    $('previewNoteValue').value = p.note || '';
    $('openPreviewDir').hidden = false;
    $('copyPreviewNote').hidden = !p.note;
  } else {
    resBox.hidden = true;
  }
}
function renderSaveProject(s) {
  const btn = $('saveAsProject');
  if (!btn) return;
  const task = s.saveProject || {};
  btn.disabled = !!task.running || busy;
  btn.textContent = task.running ? '正在另存为正式工程…' : '另存为正式工程（不覆盖原工程）';
  const el = $('saveProjectState');
  if (task.running) {
    el.className = '';
    el.textContent = '正在把当前副本另存到 OpenFilm 日常工程库（不覆盖原工程）…';
  } else if (task.error) {
    el.className = 'warn';
    el.textContent = task.error;
  } else if (task.done && task.result) {
    el.className = 'good';
    el.textContent = `已另存为正式工程「${task.result.name}」` +
      (task.result.renamed ? '（同名已自动改名，未覆盖原工程）' : '') + ` · ${task.result.folder}`;
  } else {
    el.className = '';
    el.textContent = '剪满意后可将当前独立副本另存到 OpenFilm 日常工程库；同名时自动追加「剪辑版」，绝不覆盖原工程。';
  }
}
function connectionDetail(s) {
  if (!s.run || s.phase==='local_review') return '';
  const http=s.http||{};
  const stages=[['discovery','服务发现'],['register','自动注册'],['authorize','发起授权'],['interaction','核对页'],['resume','授权回跳'],['token','令牌'],['mcp','MCP'],['authenticatedRequest','携带令牌的请求']];
  const details=stages.filter(([key])=>http[key]).map(([key,label])=>label+' '+http[key]);
  const catalog=s.authenticatedList?'已获取授权工具列表':s.catalog?'仅获取了公开工具列表':'未获取工具列表';
  const failure=({client:'客户端 ID 不匹配',redirect:'回调地址与登记值不一致',pkce:'缺少 PKCE S256 参数',request:'授权参数不完整或不支持静默授权',synthetic:'连接器仍在请求测试权限，无法用于工程副本。请使用独立工程连接器。',scope:'权限范围不匹配',resource:'MCP 地址不匹配'})[s.authFailure];
  if (failure && !s.token && !s.pending) return '授权未通过 · '+failure;
  const hint=!s.token && !s.pending && (http.authenticatedRequest===401 || http.token===400)
    ? '令牌未通过验证。请在 Gemini 连接器详情里检查是否需要重新关联。' : '';
  return [s.reason==='timeout'?'本轮已超时。':'',...details,catalog,hint].filter(Boolean).join(' · ');
}
function tutorialPromptFor(info) {
  return `你是当前 OpenFilm 工程「${info.name}」的剪辑与动效执行器。请直接调用 @OpenFilmCut 在本机完成一版可播放成片，不要只给文字建议。

我已上传工程素材的关键帧拼图/音频附件（每格左上角标有帧号与秒数）。请按以下流程执行：
1. 调用 get_project_summary 与 get_timeline 读取当前工程素材、时间线版本 rev 和支持的能力（内置转场、text 标题、page 自定义 HTML/Canvas 动效）。
2. 结合我上传的关键帧画面与音频波形/节奏挑选最佳入出点，避开黑屏、糊帧、片尾水印和切在子镜头中间的位置；画面统一使用 fit: "cover"。
3. 编排约 15~20 秒的成片节奏，按画面气质搭配合适的内置转场、开场/落版标题或自定义 HTML 动效层（op: "page"）。
4. 先调用 validate_plan 预检；若预检报错，请按报错信息自动修正直到 ok 为 true。
5. 预检通过后，立即调用 submit_plan 直接应用并推送到本机 OpenFilm 桌面版。
6. 完成后简要告诉我每个镜头的素材、入出点、转场/动效设计与成片总时长。`;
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
  if (s.awaitingSubmit) {
    hint.textContent = '当前在步骤 ④：方案预检已通过！请切回 Gemini 聊天框点「始终允许」完成写入';
  } else if (appliedCount > 0) {
    hint.textContent = `全流程已跑通（已直推第 ${appliedCount} 轮到 OpenFilm 桌面版）· 在原 Gemini 对话继续提要求即可连续修改`;
  } else if (!s.active) {
    hint.textContent = '当前在步骤 ②：点击下方「开启本次连接」（也可先在第 3 步生成关键帧拼图）';
  } else if (!s.token) {
    hint.textContent = '当前在步骤 ②：请按下方第 1、2 步完成 OpenFilmCut 回调与工程授权';
  } else if (!toolsSynced) {
    hint.textContent = '当前在步骤 ②：授权已通过，等待工具同步（旧连接器请到 Developer Mode 点 Sync schema）';
  } else if (!(s.keyframes?.files?.length) && !anyToolCalled) {
    hint.textContent = '当前在步骤 ③：点第 3 步「生成关键帧并打开文件夹」拖进 Gemini，再用 @OpenFilmCut 发起剪辑';
  } else {
    hint.textContent = '连接与工具已就绪！在 Gemini 对话框附上关键帧并选中 @OpenFilmCut 发送剪辑要求即可';
  }
}
function promptFor(info) {
  return `请作为剪辑师对「${info.name}」的独立副本大胆重剪，做一版和原片明显不同的竖屏成片。可改变镜头顺序、切点和时长，重新设计开场、反差、节奏、声音与收尾。先看附件并听口播，结合实际画面做判断；没有附件请说明依据。保持信息准确，不能改变口播原意或虚构事实。品牌、可读字幕、口播与画面要对应，注意音效落点。不要只调音量或做全片匀速变化。
实际调用 get_project_summary 和 get_timeline，核对工程、project、rev 和片段。页面片段本身有动画与文字，按主时间线的可编辑片段处理，不改 HTML，不清空工程。允许重新编排画面、剪短或分割片段、插入现有素材、改变速度和声音。保留画面区域和层级；字幕独立，调整旁白时必须考虑字幕同步。确保时间线连续，无意外静音、画面空洞、音效拖尾或同轨重叠。
调用 validate_plan 的 plan 参数必须是序列化 JSON 字符串，结构为 {"openfilm_plan":1,"project":"读取的值","rev":"读取的值","summary":"一句话说明创意、关键切点和时长","ops":[...]}。可用 {"op":"props","edits":[{"clip":"片段ID","prop":"at","value":秒数}]}，属性包括 at、start、end、speed、volume、fade、box。联动调整放同一组 edits。可用 {"op":"split","clip":"片段ID","at":成片秒数,"restId":"新ID"}、{"op":"move","clip":"片段ID","at":秒数}、{"op":"insert","clip":{"id":"新ID","src":"素材ID","time":[入点,出点]},"at":秒数,"track":轨道号}。时长=(end-start)/speed，出点不能超过源素材时长。不要把示例占位符写入实际参数。
预检失败请自行修正并重试。成功后将完全相同的方案用 submit_plan 提交一次到本机待审。停止在待审，简报实际改动、需要人工检查的地方和工具回执。不要声称已应用或已看过重剪后的成片。`;
}
function renderConfirmBox(confirmBox, mode, receipt, disabled) {
  if (approvalMode !== mode) {
    confirmBox.replaceChildren();
    if (mode) {
      const message = document.createElement('p');
      message.textContent = mode === 'linked'
        ? 'Gemini 正在等待本机确认。请确认这是你刚才发起的工程连接。'
        : '如刚才从授权等待页打开本机工作台，可在这里确认唯一待处理请求。';
      const button = document.createElement('button');
      button.type = 'button';
      button.id = mode === 'linked' ? 'approve' : 'approvePending';
      button.textContent = '确认本次 Gemini 工程授权';
      confirmBox.append(message, button);
      if (mode === 'pending') {
        const hint = document.createElement('small');
        hint.textContent = '若同时有多个请求，请从对应授权等待页点击「到本机工作台确认工程授权」。';
        confirmBox.append(hint);
      }
    }
    approvalMode = mode;
  }
  confirmBox.hidden = !mode;
  if (!mode) return;
  const button = $(mode === 'linked' ? 'approve' : 'approvePending');
  button.disabled = disabled;
  button.onclick = mode === 'linked' ? () => sync('approve', receipt) : () => sync('approvePending');
}

function render(s) {
  const first=!state;
  const justForgot = s.forgotten && !state?.forgotten;
  const localeChanged = document.documentElement.lang !== s.locale;
  state=s;
  if (localeChanged) {
    document.documentElement.lang = s.locale;
    applyDomI18n(document, s.locale);
  }
  $('locale').value = s.locale;
  if (first || localeChanged) {
    const {name, stage, duration, trackCount, clipCount, videoCount, audioCount, pickerUrl} = s.info;
    $('title').textContent = tr('project.header', { name });
    const meta = [tr('project.resolution', { width: stage.w, height: stage.h }), tr('project.duration', { count: duration }),
      tr('project.tracks', { count: trackCount }), tr('project.clips', { count: clipCount })];
    if (pickerUrl) {
      meta.push(tr('project.videos', { count: videoCount }));
      if (audioCount) meta.push(tr('project.audio', { count: audioCount }));
    }
    $('meta').textContent = meta.join('  ·  ');
    document.querySelector('#three h2').textContent = tr(pickerUrl ? 'steps.editCurrent' : 'steps.edit');
    $('toggleTutorial').textContent = tr($('tutorialPanel').hidden ? 'help.open' : 'help.close');
    $('toggleKfOpts').textContent = tr($('kfOpts').hidden ? 'keyframes.adjust' : 'keyframes.collapse');
  }
  if (first) {
    if (!s.info.pickerUrl) $('prompt').textContent=promptFor(s.info);
    if ($('tutorialPromptText')) $('tutorialPromptText').value = tutorialPromptFor(s.info);
    if (s.info.pickerUrl) {
      $('picker').hidden = false;
      $('back').href = s.info.pickerUrl;
      $('autoApplyOption').hidden = true;
      $('autoApply').checked = !!s.info.autoApply;
      $('previewOption').hidden = !s.info.videoCount;
      $('previews').checked = s.info.previews;
      $('copyPrompt').hidden = document.querySelector('#three details').hidden = true;
    }
  }
  const phase=s.phase, ready=phase==='oauth_ready', local=phase==='local_review', waiting=phase==='awaiting_redirect';
  const closed=!s.active&&!!s.run;
  const hasAuthenticatedCall = Object.values(s.calls ?? {}).some((result) => result === 'ok');
  const needsSync=ready&&s.token&&!s.authenticatedList&&!s.reused&&!hasAuthenticatedCall;
  const retry = s.canReconnect;
  $('offline').hidden=!!s.info.pickerUrl||!!s.active||!!s.offline||s.reviewStage==='applied';
  if(first && (location.hash==='#paste'||closed)) $('offline').open=true;
  if(s.offline) $('planText').value='';
  const locked = !!s.run && !retry;
  $('continuousOption').hidden = !s.info.pickerUrl;
  if (first || locked || justForgot) $('continuous').checked = first && !!s.info.pickerUrl ? true : !!s.info.continuous;
  $('continuous').disabled = locked;
  $('autoApplyOption').hidden = true;
  $('autoApply').checked = !!s.info.autoApply;
  $('autoApply').disabled = true;
  $('forget').hidden = !s.stored || !!s.active || !!s.busy;
  $('previews').disabled = locked;
  const continuous = $('continuous').checked;
  const autoApply = !!s.info.pickerUrl && !!s.info.autoApply;
  $('window').hidden=locked && (!continuous || closed);
  $('window').textContent = continuous ? '持续连接 · 授权最长 30 天' : '单次连接 · 最长 2 小时';
  $('scopeTitle').textContent = continuous ? '本机持续授权 · 仅连接当前副本' : '单个独立副本 · 权限隔离';
  $('scopeNotice').textContent = autoApply
    ? (continuous
      ? '提交方案通过预检后自动应用到独立副本并同步推送至本机 OpenFilm 桌面版，支持多轮连续修改与原生撤销。原工程保持不变。'
      : '收到有效方案后自动应用到独立副本并同步推送至本机 OpenFilm 桌面版，2 小时内支持连续多轮修改与原生撤销。原工程保持不变。')
    : continuous
      ? '提交方案后保持连接。每次应用仍需本机确认，修改只保存在副本中。关闭标签页不会断开连接。'
      : '本次连接收到方案后自动关闭公网入口，仍可在本机确认或丢弃。关标签页不会结束本次连接。修改只保存在副本中。';
  if ($('previews').disabled) $('previews').checked = s.info.previews;
  $('previewNotice').textContent = !$('previews').checked ? '抽帧预览已关闭。' :
    !s.run || retry || s.previewCount == null ? '本次授权的工程摘要将附带可用的视频缩略图。' :
    '已准备 ' + s.previewCount + ' / ' + Math.min(6,s.info.videoCount) + ' 段视频的抽帧预览。' +
    (s.previewCount < Math.min(6,s.info.videoCount) ? '未能抽帧的视频仅提供素材信息。' : '');
  if (s.info.pickerUrl) document.querySelector('#three p').textContent = needsSync
    ? syncHint
    : ready && s.token
      ? (autoApply
        ? '选中 @OpenFilmCut，直接描述想要的效果。方案通过预检后将自动应用到副本并直推本机 OpenFilm 桌面版，可多轮连续修改。'
        : '选中 @OpenFilmCut，直接描述想要的效果。也可以在原对话里继续修改。提交后在本机查看方案。')
      : '请先完成上方授权。已有剪辑要求可以留在原对话里，授权通过后直接让 Gemini 继续。';
  else if (needsSync) document.querySelector('#three p').textContent = syncHint;
  else document.querySelector('#three p').innerHTML = defaultThreeHtml;
  $('one').hidden=$('two').hidden=!!s.offline;
  $('status').textContent = tr(local ? 'ui.status.localReview' : closed ? 'ui.status.closed' : ready
    ? (s.token ? 'ui.status.authorized' : 'ui.status.awaitingAuthorization')
    : waiting ? 'ui.status.awaitingCallback' : s.active ? 'ui.status.connecting' : 'ui.status.ready');
  $('toggle').textContent = tr(retry ? 'project.reconnect' : closed ? 'project.ended' : local ? 'project.endReview' : s.active ? 'steps.disconnect' : 'project.connect');
  $('toggle').disabled=(closed&&!retry)||phase==='closing'||busy||
    (!s.active && s.ngrok?.credential?.phase === 'awaiting_user');
  $('toggle').className=s.active?'stop':'';
  const n=Math.max(0,Math.ceil((s.expires-Date.now())/1000));
  $('time').textContent=s.expires?(local?'待审剩余 ':'')+[Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':'):'';
  $('setup').hidden=!s.url||s.token;
  $('callback').hidden=!waiting;
  $('url').value=s.url||'';
  const root = /^https:\/\/[a-z0-9-]+\.ngrok-free\.(?:dev|app)\/project\/mcp$/.test(s.url || '') ? new URL('/', s.url).href : '';
  $('ngrokWarmup').hidden = !root;
  if (root) $('ngrokRoot').href = root;
  else $('ngrokRoot').removeAttribute('href');
  $('connect').href='https://gemini.google.com/customize/connectors';
  document.querySelector('#one h2').textContent = tr(s.resumed && s.token ? 'steps.connected' : s.reused ? 'steps.relink' : 'steps.connectProject');
  $('guide').textContent=s.problem || (closed||local?'公网已断开。':needsSync?'授权已通过，但尚未收到 Gemini 同步工具列表。若是重新连接已有 OpenFilmCut，请到 Developer Mode（gemini.google.com/devmode）→ Tool schemas 点 Sync schema。':s.token?'已通过授权。请使用 OpenFilmCut。':ready?
    (s.reused?'在 Gemini 使用已有 OpenFilmCut。若提示 401，请在连接器详情重新关联。':'回调已接受。已有 OpenFilmCut 请回到刚才的授权页，按 Ctrl+R 刷新。首次添加请回 Gemini 点 Next（自动注册会自动弹出核对页）。'):
    waiting?'复制下方 MCP Server URL 粘贴到 Gemini 点「下一个 / Next」即可自动注册回调（未完成授权前读取工程会返回 401；旧手动连接器可展开兼容选项提交 Google 回调地址）。':
    continuous
      ? '从工作台切换工程可自动连接，授权最长 30 天。到期后需要重新授权。'
      : autoApply
        ? '方案通过预检后将自动应用到副本并推送至 OpenFilm 桌面版。本次连接最长 2 小时，支持连续修改。请使用工程连接器 OpenFilmCut。'
        : '收到有效方案就会断开。本次连接最长 2 小时。请使用工程连接器 OpenFilmCut。');
  const pendingNow = ready && s.pending && s.pending > Date.now();
  const receipt = pendingReceipt();
  if (s.approval === 'approved' || s.approval === 'duplicate' || s.approval === 'expired' || s.approval === 'closed' || local || closed || (s.pending && s.pending <= Date.now())) clearPendingReceipt();
  const pendingStarted = !!pendingNow && !priorPendingNow;
  priorPendingNow = !!pendingNow;
  const confirmBox = $('confirm');
  const confirmMode = pendingNow && !(s.approval && !['ambiguous','unknown'].includes(s.approval))
    ? receipt ? 'linked' : 'pending'
    : '';
  renderConfirmBox(confirmBox, confirmMode, receipt, busy || s.approval === 'checking');
  const bindingComplete = !!s.token && (!!s.authenticatedList || hasAuthenticatedCall || s.reviewStage === 'applied');
  if (pendingNow && !bindingComplete && (approvalScrollPending || pendingStarted)) {
    $('firstBindBox').open = false;
    userToggledBindBox = true;
    confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    approvalScrollPending = false;
  }
  $('auth').textContent=needsSync?'授权已通过，等待工具列表同步。请到 Developer Mode（gemini.google.com/devmode）→ Tool schemas 点 Sync schema，确认右侧「工具同步」变为「已同步」。':s.token?'授权成功。首次添加请保存连接器，已有 OpenFilmCut 可直接回到原对话。':s.pending&&s.pending<=Date.now()?'编号已过期，回 Gemini 重新连接。':
    ({checking:'正在确认工程授权，等待授权页自动回跳…',approved:'工程授权已确认。等待页会自动回跳。',duplicate:'工程授权已确认，等待页会自动回跳。',unknown:'没有唯一的待确认请求，请从对应授权等待页点击本机确认链接。',ambiguous:'同时有多个待确认请求。请从你要授权的等待页点击本机确认链接。',expired:'授权请求已过期，请重新连接。'})[s.approval]||'在等待页点「到本机工作台确认工程授权」打开本机页面后，点击一次「确认本次 Gemini 工程授权」按钮完成授权。';
  if(s.reused){
    $('setup').hidden=true;
    if(s.token) $('auth').textContent=needsSync
      ? '授权已通过，等待工具列表同步。请到 Developer Mode（gemini.google.com/devmode）→ Tool schemas 点 Sync schema，确认右侧「工具同步」变为「已同步」。'
      : continuous?'已授权。提交后可继续剪辑。':autoApply?'本次授权成功。方案通过预检后将自动应用并推送至桌面版。':'本次授权成功。项目提交后自动断开。';
    if(!s.token&&!s.pending&&!s.approval&&!closed) $('auth').textContent='请在 Gemini 重新关联，等待出现工程授权页。';
  }
  if (waiting) $('auth').textContent = tr('steps.waitingConnection');
  if (pendingNow && !s.approval) $('auth').textContent = tr('steps.confirming');
  if (closed || local) $('auth').textContent = tr('steps.connectionClosed');
  if (s.resumed && s.token && ready && !s.pending && !s.problem) {
    $('guide').textContent='已复用本机 Gemini 全局授权 · 直接在 Gemini 用 @OpenFilmCut 继续剪辑即可，切换工程无需重连';
    $('auth').textContent = tr('steps.localAccess');
  }
  if(s.cacheFailed && s.token && !closed && !local) $('guide').textContent='本次授权已通过，未能保存工程连接器的回调地址。';
  $('token').textContent = tr(local || closed ? 'monitor.disconnected' : s.token ? 'monitor.authorized' : 'monitor.waitingLabel');
  const toolsSynced = !!s.authenticatedList || hasAuthenticatedCall;
  $('toolsReady').textContent = tr(local || closed ? 'monitor.disconnected' : toolsSynced ? 'monitor.synced' : s.token ? 'monitor.syncPending' : 'monitor.waitingLabel');
  $('toolsReady').className=local||closed?'':toolsSynced?'good':s.token?'warn':'';
  $('connectionDetail').textContent=connectionDetail(s);
  $('connectionDetail').hidden=!$('connectionDetail').textContent;
  const waitingSubmitApproval = !!s.active && !!s.token && !!s.awaitingSubmit;
  for(const name of ['get_project_summary','get_timeline','validate_plan','submit_plan']){
    const v=s.calls[name];
    if (name === 'submit_plan' && waitingSubmitApproval) {
      $(name).textContent = tr('monitor.allowInGemini');
      $(name).className = 'warn';
    } else {
      $(name).textContent = tr(({ ok: 'monitor.success', error: 'monitor.failed', rejected: 'monitor.rejected' })[v] ?? 'monitor.waitingLabel');
      $(name).className=v==='ok'?'good':v==='error'||v==='rejected'?'warn':'';
    }
  }
  if ($('submitApprovalAlert')) $('submitApprovalAlert').hidden = !waitingSubmitApproval;
  if ($('submitGuide')) $('submitGuide').hidden = !!s.offline;
  $('progress').textContent = s.offline ? tr('monitor.validatedLocally') : Object.values(s.calls).filter(v=>v==='ok').length+' / 4';
  document.querySelector('.tools').hidden=document.querySelector('.checks').hidden=!!s.offline;
  $('submitPlanLabel').textContent = tr(autoApply ? 'monitor.push' : 'monitor.pending');
  const canReview = local || (ready && continuous && ['pending','confirmed','applied'].includes(s.reviewStage));
  const applied = autoApply && s.autoApply && s.autoApply.appliedCount > 0 ? s.autoApply : null;
  $('desktop').hidden = !applied;
  $('desktop').disabled = !applied;
  // Normal project workbench (`autoApply`) provides project binding & connection only — no editing, review editor, or undo controls in the browser UI.
  $('undoAuto').hidden = true;
  $('undoAuto').disabled = true;
  $('editor').hidden = autoApply;
  $('editor').textContent = '打开副本看方案 ↗';
  $('editor').style.background = '';
  $('editor').style.color = '';
  $('editor').style.border = '';
  $('editor').disabled = s.info.pickerUrl ? !canReview : !(ready || local);
  if (applied) {
    const pushMsg = applied.desktopPushed
      ? '，已同步推送至 OpenFilm 桌面版'
      : '（请打开本机 OpenFilm 桌面版查看）';
    $('reviewState').textContent = `已自动应用第 ${applied.appliedCount} 轮到副本${pushMsg}` + (applied.summary ? ` · ${applied.summary}` : '');
  } else if (autoApply) {
    $('reviewState').textContent = ({
      failed: '应用失败，请核对副本后重试。',
      stale: '时间线已更新，请让 Gemini 重新读取后再提交。',
    })[s.reviewStage] || '方案通过预检后将自动应用到副本并推送至 OpenFilm 桌面版。';
  } else {
    $('reviewState').textContent=({pending:closed?'待审已结束。':canReview?'方案已收到，请打开副本确认。':'方案已收到，正在断开公网。',confirmed:'等待应用结果。',applied:'已应用到副本，请播放核对。',failed:'应用失败，请核对副本。',stale:'方案已失效。',discarded:'方案已丢弃。'})[s.reviewStage]||'提交后请在这里打开副本查看。';
  }
  renderKeyframes(s);
  renderPreviewSheet(s);
  renderNgrok(s);
  renderSaveProject(s);
  renderFirstBindGuide(s);
  renderFlowchart(s);
  $('quitWorkbench').disabled = false;
}
async function sync(action,value) {
  if (busy || quitting) return;
  const request=++seq;
  if(action){
    busy=true;showError();
    if (action === 'exportKeyframes' || action === 'openKeyframesDir') keyframeUiError = '';
  }
  try {
    const command = ['configureNgrokToken','importSystemNgrokToken'].includes(action) ? {action} : {action,run:state?.run,value};
    const r=await fetch(action?'/control':'/status',{method:action?'POST':'GET',headers:{'x-local-key':key,'content-type':'application/json'},
      body:action?JSON.stringify(command):undefined,signal:AbortSignal.timeout(action==='pastePlan'?30000:6500)});
    const s=await r.json();
    if (request!==seq) return;
    if(!r.ok) {
      const message = s.error || '请刷新页面。';
      if (action === 'exportKeyframes' || action === 'openKeyframesDir') return showKeyframeError(message) || showError(message);
      return showError(message);
    }
    busy=false; render(s);
  } catch {
    if(request!==seq) return;
    const message = '本机助手未响应。请重新打开「用 Gemini 剪辑工程」。';
    if (action === 'exportKeyframes' || action === 'openKeyframesDir') showKeyframeError(message);
    else showError(message);
  }
  finally {
    if(action) busy=false;
    if (action === 'setLocale') $('locale').value = state?.locale ?? document.documentElement.lang;
  }
}
applyDomI18n(document, document.documentElement.lang);
$('locale').value = document.documentElement.lang;
$('locale').onchange = () => {
  if (busy || quitting) $('locale').value = document.documentElement.lang;
  else sync('setLocale', $('locale').value);
};
$('toggle').onclick = () => {
  if (state.reviewStage === 'pending' && !confirm('结束后将丢失尚未应用的方案。确定结束？')) return;
  if (state.active) return sync('stop');
  sync('connect', state.info.pickerUrl ? {previews:$('previews').checked, continuous:$('continuous').checked, autoApply:Boolean(state.info.autoApply)} : undefined);
};
if ($('step1ConnectBtn')) $('step1ConnectBtn').onclick = () => $('toggle').click();
if ($('firstBindBox')) {
  $('firstBindBox').querySelector('summary')?.addEventListener('click', () => {
    userToggledBindBox = true;
  });
}
$('continuous').onchange = () => render(state);
$('autoApply').onchange = () => render(state);
$('pastePlan').onclick=()=>sync('pastePlan',$('planText').value);
$('submit').onclick=()=>sync('redirect',$('redirect').value);
$('desktop').onclick=()=>sync('openDesktop');
$('undoAuto').onclick=()=>{if(confirm('撤销最近一次 AI 修改，恢复到上一版本？'))sync('undoLast');};
$('editor').onclick=()=>sync('openEditor');
$('forget').onclick=()=>{if(confirm('清除本机所有工程的 Gemini 授权？下次需要重新授权。'))sync('forget');};
if ($('quitWorkbench')) $('quitWorkbench').onclick=async()=>{
  if (!state || quitting) return;
  if (!confirm(tr('picker.quitConfirm'))) return;
  quitting = true;
  seq++;
  for(const button of document.querySelectorAll('button')) button.disabled=true;
  $('status').textContent = tr('ui.quitBusy');
  try {
    const response = await fetch('/control',{
      method:'POST',
      headers:{'x-local-key':key,'content-type':'application/json'},
      body:JSON.stringify({action:'quitWorkbench',run:state.run}),
    });
    if (!response.ok) throw Error((await response.json()).error);
    $('status').textContent = tr('ui.quitRequested');
  } catch (error) {
    quitting = false;
    render(state);
    showError(error instanceof TypeError ? '无法连接本机助手，请确认工作台是否已结束。' : error.message);
  }
};
if ($('downloadNgrok')) $('downloadNgrok').onclick=()=>sync('downloadNgrok');
if ($('ngrokDomain')) $('ngrokDomain').addEventListener('input',()=>{ngrokDomainDirty=true;});
$('importSystemNgrokToken').onclick=()=>sync('importSystemNgrokToken');
if ($('saveNgrokDomain')) $('saveNgrokDomain').onclick=()=>sync('saveNgrokDomain',$('ngrokDomain').value.trim());
if ($('openNgrokDashboard')) $('openNgrokDashboard').onclick=()=>sync('openNgrokDashboard');
if ($('configureNgrokToken')) $('configureNgrokToken').onclick=()=>sync('configureNgrokToken');
if ($('forgetNgrokToken')) $('forgetNgrokToken').onclick=()=>{
  if(confirm('删除本机已保存的 ngrok Authtoken？')) sync('forgetNgrokToken');
};
if ($('exportPreviewSheet')) $('exportPreviewSheet').onclick=()=>sync('exportPreviewSheet',{count:12});
if ($('openPreviewDir')) $('openPreviewDir').onclick=()=>sync('openPreviewDir');
$('saveAsProject').onclick=()=>sync('saveAsProject');
if ($('toggleTutorial')) {
  const applyTutorialOpen = (open) => {
    $('tutorialPanel').hidden = !open;
    $('toggleTutorial').setAttribute('aria-expanded', String(open));
    $('toggleTutorial').textContent = tr(open ? 'help.close' : 'help.open');
    try { localStorage.setItem('openfilm_wb_tutorial_open', open ? '1' : '0'); } catch {}
  };
  let initialOpen = false;
  try { initialOpen = localStorage.getItem('openfilm_wb_tutorial_open') === '1'; } catch {}
  if (initialOpen) applyTutorialOpen(true);
  $('toggleTutorial').onclick = () => applyTutorialOpen($('tutorialPanel').hidden);
  if ($('navTutorialBtn')) {
    $('navTutorialBtn').onclick = () => {
      const next = $('tutorialPanel').hidden;
      applyTutorialOpen(next);
      if (next) $('flowBanner')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }
}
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
for(const button of document.querySelectorAll('[data-copy]')){
  const label=button.textContent;
  button.onclick=async()=>{
    const field=$(button.dataset.copy);
    try{await navigator.clipboard.writeText(field.value||field.textContent);button.textContent='已复制';setTimeout(()=>button.textContent=label,1300);}
    catch{if(field.select){field.hidden=false;field.select();}else{const det=field.closest('details');if(det)det.open=true;getSelection().selectAllChildren(field);}showError('请按 Ctrl+C 复制已选内容。');}
  };
}
async function poll(){await sync();setTimeout(poll,1100);}
poll();
