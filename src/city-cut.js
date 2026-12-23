const $ = id => document.getElementById(id);
const key = document.querySelector('meta[name="local-key"]').content;
let state;

function updateButtons() {
  if (!state) return;
  const typed = $('folderInput').value.trim();
  $('applyPath').disabled = state.busy || !typed;
  $('toggle').disabled = state.busy || (!state.name && !typed);
}

function render(next) {
  const prevPath = state?.path || '';
  state = next;
  $('name').textContent = state.name || '尚未选择工程';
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
  $('choose').hidden = !!state.folder;
  $('options').hidden = !!state.folder;
  $('session').hidden = !state.folder;
  $('folder').textContent = state.folder || '';
  $('resume').hidden = !state.url;
  $('resume').href = state.url || '';
  $('message').textContent = state.active ? '当前连接仍在进行。' : '';
  $('choose').disabled = $('previews').disabled = $('folderInput').disabled = state.busy;
  updateButtons();
  $('switch').disabled = state.busy;
  $('finish').disabled = state.active || state.busy;
}

async function sync(action) {
  $('error').hidden = true;
  let value;
  if (action === 'resume') {
    value = state.last.id;
  } else if (action === 'setPath') {
    value = $('folderInput').value.trim();
  } else if (action === 'prepare') {
    const typed = $('folderInput').value.trim();
    value = typed && typed !== (state.path || '')
      ? { previews: $('previews').checked, path: typed }
      : $('previews').checked;
  }
  if (action) {
    for (const element of document.querySelectorAll('button,input')) element.disabled = true;
    $('message').textContent = {
      choose:'请在系统窗口选择工程（也可在窗口顶部地址栏直接粘贴路径）。',
      setPath:'正在校验工程路径…',
      prepare:'正在复制并检查素材，准备本机工程助手…',
      switch:'正在结束当前项目并准备切换…',
      finish:'正在结束工作台…',
    }[action];
  }
  try {
    const response = await fetch(action ? '/control' : '/status', {
      method:action ? 'POST' : 'GET', redirect:'error',
      headers:{'x-local-key':key, 'content-type':'application/json'},
      body:action && JSON.stringify({action, run:state.run, value}),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '页面已过期，请刷新。');
    render(result);
    if (result.busy || result.active) setTimeout(() => sync(), 1500);
    if (['prepare','resume'].includes(action) && result.url) location.assign(result.url);
  } catch (error) {
    if (state) render(state);
    $('error').hidden = false;
    const raw = String(error?.message || '');
    $('error').textContent = (error instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(raw))
      ? '无法连接本机工作台后台（可能已关闭黑色命令行窗口或后台进程已退出）。请关掉本页，重新双击「用 Gemini 剪辑工程.cmd」并保留黑色命令行窗口。'
      : raw;
  }
}
$('choose').onclick = () => sync('choose');
$('applyPath').onclick = () => sync('setPath');
$('folderInput').oninput = () => updateButtons();
$('folderInput').onkeydown = (event) => {
  if (event.key === 'Enter' && $('folderInput').value.trim()) {
    event.preventDefault();
    sync('setPath');
  }
};
$('continue').onclick = () => sync('resume');
$('toggle').onclick = () => sync('prepare');
$('switch').onclick = () => sync('switch');
$('finish').onclick = () => sync('finish');
window.addEventListener('pageshow', () => sync());
