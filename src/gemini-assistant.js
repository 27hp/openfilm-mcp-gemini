const $ = id => document.getElementById(id);
const key = document.querySelector('meta[name="local-key"]').content;
let state = {}, busy = false, seq = 0;
let selectedProvider = false;
$('provider').onchange = () => { selectedProvider = true; render(state); };
if (location.hash === '#trailer') $('trailerMode').checked = true;
if (['#creative','#connect'].includes(location.hash)) $('creativeMode').checked = true;
if (location.hash === '#connect') $('remember').checked = true;
const remaining = end => Math.max(0, Math.ceil((end - Date.now()) / 1000));
const clock = n => [Math.floor(n/60), n%60].map(x => String(x).padStart(2,'0')).join(':');
function label(id, value, tone = '') { $(id).textContent = value; $(id).className = tone; }
function error(text = '') { $('error').hidden = !text; $('error').textContent = text; }
function step(id, active, done) { $(id).className = 'step' + (done ? ' done' : active ? ' current' : ''); }
const originalPrompt = $('prompt').textContent;
const reviewPrompt = '先查看这个工程的素材和时间线。保留原片段，在后面接第二个视频的前 2 秒，新增一条音乐轨，从第 0 秒铺满全片，音量 20%。先预检，通过后提交到本机待审。请报告提交结果，等我在编辑器确认。';
const trailerPrompt = $('trailerPrompt').content.textContent;
const creativePrompt = `请将 TrailerVerify 自由重剪成一条 8 秒的运动短片。你是剪辑师，自己决定创意、镜头顺序、切点、速度和声音设计。希望画面节奏有明显变化，开头抓人，结尾完整。附件如有，是原时间线的混音预览，请结合画面和声音判断。没有附件时如实说明依据。保留画幅、字幕、标题、动画和嵌套时间线，不清空工程。
实际调用 get_project_summary 和 get_timeline，读取 project、rev、素材时长和片段 ID。再调用 validate_plan，参数 plan 为 JSON 字符串，内容为 {"openfilm_plan":1,"project":"原值","rev":"原值","summary":"用一句中文说明创意和关键改动","ops":[...]}。
可用操作包括 {"op":"props","edits":[{"clip":"片段ID","prop":"属性名","value":值}]}，属性可选 at、start、end、speed、volume、fade、reverse。联动调整放入同一组 edits。另有 {"op":"split","clip":"片段ID","at":成片秒数,"restId":"新ID"}、{"op":"move","clip":"片段ID","at":成片秒数}。用秒计时，片段长度=(end-start)/speed，出点不超过源 dur，同轨不重叠，主画面不留空隙，遵守锁定轨道。
预检失败请自行修正后重新预检。核对成片时长和修改统计，成功后把同一方案原样调用 submit_plan 一次，停在本机待审。请简报创意、实际变动和提交状态，工具失败时说明失败步骤。`;
function modeUI(review) {
  const trailer = $('trailerMode').checked;
  const creative = $('creativeMode').checked;
  $('creativeSteps').hidden = !creative;
  $('trailerSteps').hidden = !trailer;
  label('editor',trailer || creative ? '打开 TrailerVerify 测试副本 ↗' : '打开合成工程编辑器 ↗');
  if (creative) {
    label('modeHint','由 Gemini 设计剪辑，保留本机确认。');
    label('boundary','TrailerVerify 临时副本 · 自由剪辑');
    label('testGuide','将应用命名为 TrailerCreative。在 Gemini 新对话用 @ 选中它，可附上原片预览，再粘贴指令一次发送。');
    if ($('prompt').textContent !== creativePrompt) $('prompt').textContent = creativePrompt;
    return;
  }
  if (trailer) {
    label('modeHint','只改临时副本，需在本机编辑器确认。');
    label('boundary','TrailerVerify 临时副本 · 8 秒 / 8 轨');
    label('testGuide','将应用命名为 TrailerRepair，在 Gemini 新对话输入 @TrailerRepair 选中它，再粘贴测试指令。');
    if ($('prompt').textContent !== trailerPrompt) $('prompt').textContent = trailerPrompt;
    return;
  }
  label('testGuide','保存本轮应用后，在 Gemini 新对话里用 @ 选中它，发送测试指令。');
  label('modeHint',review ? '可提交到本机。只有在合成工程编辑器点击确认，才会写入。' : '仅查询和预检，不写入工程。');
  label('boundary',review ? '仅限合成工程 · 本机确认' : '仅限合成工程 · 只读');
  if ($('prompt').textContent !== (review ? reviewPrompt : originalPrompt)) $('prompt').textContent = review ? reviewPrompt : originalPrompt;
}
for (const id of ['readMode','reviewMode','trailerMode','creativeMode','remember']) $(id).onchange = () => render(state);
function render(s) {
  if (s.run !== state.run || s.phase !== state.phase) {
    error();
    $('redirect').value = '';
    $('code').value = '';
  }
  state = s;
  const ready = s.phase === 'oauth_ready', address = s.phase === 'awaiting_redirect';
  const live = s.active, closing = s.phase === 'closing';
  if (live) $('provider').value = s.provider;
  else if (!selectedProvider) $('provider').value = s.ngrokReady ? 'ngrok' : 'cloudflare';
  const fixed = $('provider').value === 'ngrok';
  $('provider').disabled = $('fresh').disabled = !!live;
  $('freshBox').hidden = !fixed || !!live;
  if (live) {
    $('creativeMode').checked = !!s.creativeMode;
    $('trailerMode').checked = !!s.trailerMode && !s.creativeMode;
    $('reviewMode').checked = !!s.reviewMode && !s.trailerMode;
    $('readMode').checked = !s.reviewMode;
  }
  $('creativeMode').disabled = $('trailerMode').disabled = $('reviewMode').disabled = $('readMode').disabled = !!live;
  if (live) $('remember').checked = !!s.remember;
  $('remember').disabled = !!live;
  $('rememberBox').hidden = !fixed || !$('creativeMode').checked;
  $('forget').hidden = live || !s.stored;
  const remember = !$('rememberBox').hidden && $('remember').checked;
  label('providerHint',!fixed ? '每轮分配新地址，需重新添加连接器。' : !s.ngrokReady ? '请先配置本机 ngrok 令牌。'
    : remember ? '仅限 TrailerVerify 副本。首次授权后，双击「启动 Gemini 工作台」会自动连接。' : '地址固定，授权限本轮 2 小时。');
  label('disconnectHint',remember ? '关标签页不会断开。点「断开连接」或运行「停止工作台」关闭公网入口。断开后可忘记授权。'
    : '关闭标签页不会立即断开，请点「结束联调」撤销本轮授权。');
  modeUI($('reviewMode').checked);
  $('repair').hidden = !s.trailerMode || s.creativeMode;
  label('repair',s.correction === 'corrected' ? '已验证先越界、再修正，同一方案预检通过。'
    : s.correction === 'rejected' ? '已拒绝 9 秒出点，等待 Gemini 自行修正。' : '等待首次越界预检。',
    s.correction === 'corrected' ? 'good' : '');
  $('connectLink').href = s.url && !s.reused ? 'https://gemini.google.com/customize/connectors?mcp_url=' + encodeURIComponent(s.url) : 'https://gemini.google.com/customize/connectors';
  $('firstSetup').hidden = !!s.reused;
  const total = s.reviewMode ? 4 : 3;
  $('reviewTool').hidden = $('reviewMeter').hidden = !s.reviewMode;
  $('editorBox').hidden = !(ready && s.reviewMode);
  label('reviewState',s.editorFailed ? '编辑器打开失败，请重试。' : ({
    pending: '方案已收到。请在编辑器里查看并确认。',
    confirmed:'已确认，等待编辑器回执。', applied:s.creativeMode ? '已应用。播放预览后可交给桌面版保存，或在临时工程撤销。' : s.trailerMode ? '点「完成」后播放末尾，再点顶栏「撤销本次修改」。' : '本轮曾应用方案，可在编辑器中查看或撤销。',
    restored:'已核实 film.html 逐字节恢复，可以结束联调。',
    discarded:'方案已丢弃，时间线未变。', failed:'编辑器未能确认应用结果，请检查时间线。',
    stale:'方案已失效。请让 Gemini 重新读取工程并提交。'
  })[s.reviewStage] || '先打开编辑器，收到方案后会弹出确认窗口。到期前请完成预览和撤销。');
  const count = Object.values(s.calls).filter(v => v === 'ok').length;
  label('local',live ? '本机运行中' : '本机就绪','pill good');
  label('toggle', closing ? '正在关闭…' : remember ? live ? '断开连接' : '连接 Gemini' : live ? '结束联调' : s.run ? '重新联调' : '开始联调', live ? 'stop' : '');
  $('toggle').disabled = closing || busy || (!live && fixed && !s.ngrokReady);
  $('time').textContent = live && s.expires ? clock(remaining(s.expires)) : live && remember ? '随工作台停止' : '';
  step('one', !ready, ready);
  step('two',ready && (!s.token || s.pending),ready && s.token && !s.pending);
  step('three',ready && s.token,count === total);
  $('setup').hidden = !(address || ready || s.phase === 'activating');
  $('callback').hidden = !address;
  if ($('url').value !== (s.url || '')) $('url').value = s.url || '';
  const status = { starting:'正在准备隔离工程和 HTTPS 地址…', activating:'正在配置回调…',
    awaiting_redirect:fixed ? '首次配置固定地址。请复制 Gemini 的回调并提交，之后会为这个域名记住回调。' : '本轮只使用下方新地址。请勿复用旧连接器。',
    oauth_ready:s.reused ? '已复用该域名的回调。在 Gemini 打开已有连接器并按提示重新授权。如已更换连接器，可结束本轮并勾选「重新设置回调」。' : '回调已接受。回到 Gemini 点击 Next，确认本轮域名后继续。',
    closing:'正在关闭隧道并撤销授权…', closed:s.reason === 'timeout' ? '2 小时已到，入口已关闭。' : '本轮已结束，授权及临时地址已失效。',
    interrupted:'联调进程意外退出，请检查本机状态。', cleanup_failed:'部分资源未能确认关闭，请检查本机进程。' };
  if (remember) {
    status.idle = '点「连接 Gemini」开放固定 HTTPS 入口。每次连接都会建立新的测试副本，停止工作台即断开。';
    status.closing = '正在断开连接，保留本机授权…';
    if (s.reused) status.oauth_ready = '固定地址已就绪。直接到 Gemini 选择 @TrailerCreative 发送指令。只有 Gemini 要求重新连接时才需授权。';
  }
  label('guide', s.problem || (s.forgotten ? '已清除本机授权，旧令牌不再有效。' : s.cacheFailed && ready ? '本机未能保存回调，本轮可继续。' : fixed && s.phase === 'closed' ? '连接已关闭。下次可重新启动同一固定地址。' : status[s.phase]) || '点击「开始联调」后打开 HTTPS 入口，2 小时后自动关闭。');
  const pending = ready && s.pending && remaining(s.pending) > 0;
  if (s.approval === 'approved' && s.pending === undefined) $('code').value = '';
  $('confirm').hidden = !pending;
  $('approve').disabled = busy || s.approval === 'checking';
  $('submit').disabled = busy;
  $('expiry').textContent = pending ? '此编号剩余 ' + clock(remaining(s.pending)) + (s.trailerMode ? '，仅批准读取 TrailerVerify 临时副本和提交待审。' : s.reviewMode ? '，批准合成工程读取和提交待审，不授权直接写入。' : '，仅批准合成工程只读请求。') : '';
  const instructions = { checking:'正在核对编号…', approved:'已批准一次。回到原授权页点「检查确认结果」。',
    duplicate:'已经批准过，请回原页检查确认结果。', unknown:'编号不匹配，请复制当前等待页上的编号。', expired:'编号已过期，请从 Gemini 重新连接。' };
  const approval = !ready ? '请在 Gemini 确认连接，再将等待页编号粘贴到这里，无需切换终端。'
    : s.pending && !pending ? instructions.expired : s.token && !s.pending ? s.reused ? '授权已验证。' : '已收到令牌。请在 Gemini 保存本轮应用。'
    : remember && s.reused && !s.pending && !s.approval ? '等待首次真实调用验证授权。无需主动重建连接器。'
    : instructions[s.approval] || (pending ? '已收到请求，请粘贴你当前授权页上的核对编号。' : '等待 Gemini 发起授权。请在 Google 页面确认继续。');
  label('approval',approval,s.approval === 'unknown' || (s.pending && !pending) ? 'warn' : '');
  label('progress',count+' / '+total);
  document.querySelectorAll('.meter i').forEach((el,i) => el.classList.toggle('hit',i<count));
  label('token',s.token ? '已验证' : '等待',s.token ? 'good' : '');
  label('catalog',s.authenticatedList ? '已授权读取' : s.catalog ? '仅公开目录' : '等待',s.authenticatedList ? 'good' : '');
  for (const [name,value] of Object.entries(s.calls)) {
    label(name,({ok:'已成功',waiting:'未调用',rejected:'未通过',error:'调用失败'})[value],value==='ok'?'good':value==='waiting'?'':'warn');
  }
  label('result',count === total ? (s.reviewMode ? '四项工具已调用，提交与应用分开确认' : '三项工具均已调用成功') : !live ? s.run ? '本轮已结束' : '等待开始联调'
    : count ? '已收到部分工具调用' : s.authenticatedList ? '工具已发现，等待实际调用' : s.token ? '等待工具发现' : '等待授权',count === total ? 'good' : '');
  label('note',s.saveFailed ? '本机摘要保存失败，页面仍显示实时记录。' : s.calls.validate_plan === 'rejected' ? '预检已拒绝，请让 Gemini 读取最新版本再修正方案。'
    : s.denied && count < total ? '检测到未授权调用，请检查当前选中的连接器和账号关联。'
    : '只有服务端收到工具调用并返回成功才会计数。仅发现工具不会计入。');
}
async function sync(command) {
  if (busy) return;
  const current = ++seq;
  if (command) { busy = true; error(); $('toggle').disabled = true; }
  try {
    const res = await fetch(command ? '/control' : '/status', { method: command ? 'POST' : 'GET',
      headers: {'x-local-key': key, 'content-type':'application/json'},
      body: command ? JSON.stringify({ ...command, run: state.run }) : undefined, signal: AbortSignal.timeout(4500) });
    const data = await res.json();
    if (current !== seq) return;
    if (!res.ok) { error(data.error || '请刷新页面，重新连接本机助手。'); return; }
    if ($('local').textContent === '本机已断开') error();
    busy = false;
    render(data);
  } catch {
    if (current === seq) {
      label('local','本机已断开','pill warn');
      $('toggle').disabled = true;
      error('无法连接本机助手，请重新运行「scripts/dev/Gemini 联调助手.cmd」并刷新。');
    }
  } finally { if (command) busy = false; }
}
$('editor').onclick = () => sync({action:'openEditor'});
$('forget').onclick = () => {
  if (confirm('清除本机 TrailerVerify 授权？下次需要重新授权，保留 ngrok 凭据和回调地址。')) sync({action:'forget'});
};
$('toggle').onclick = () => {
  if (state.active) {
    if (['pending','confirmed','applied'].includes(state.reviewStage) && !confirm('断开将关闭临时编辑器。需要保留结果请先交给桌面版。现在断开？')) return;
    return sync({action:'stop'});
  }
  const provider = $('provider').value;
  const fresh = provider === 'ngrok' && $('fresh').checked;
  const remember = provider === 'ngrok' && $('creativeMode').checked && $('remember').checked;
  if (fresh && remember && state.stored && !confirm('提交新回调时将清除旧授权，确定继续？')) return;
  $('fresh').checked = false;
  return sync({provider, fresh, remember, action:$('creativeMode').checked ? 'startCreative' : $('trailerMode').checked ? 'startTrailer' : $('reviewMode').checked ? 'startReview' : 'start'});
};
for (const [id,button,action] of [['redirect','submit','redirect'],['code','approve','approve']]) {
  $(button).onclick = () => {
    if (busy) return;
    const value = $(id).value;
    if (id === 'code') $(id).value = '';
    sync({action,value});
  };
  $(id).onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $(button).click(); };
}
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* Edge may deny clipboard permission; fall through. */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch { return false; }
}
for (const button of document.querySelectorAll('[data-copy]')) {
  const original = button.textContent;
  button.onclick = async () => {
    const source = $(button.dataset.copy);
    const ok = await copyText(source.value || source.textContent);
    if (ok) {
      button.textContent = '已复制';
      setTimeout(() => { button.textContent = original; },1400);
    } else {
      if (source.select) source.select();
      else { source.closest('details').open = true; window.getSelection().selectAllChildren(source); }
      error('已选中内容，按 Ctrl+C 手动复制。');
    }
  };
}
for (const el of document.querySelectorAll('input[readonly], code')) el.setAttribute('translate', 'no');
async function poll() { await sync(); setTimeout(poll, state.active ? 850 : 2200); }
poll();
