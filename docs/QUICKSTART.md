[English](QUICKSTART.en.md) | 简体中文

# OpenFilmCut v0.4.0 · 3 分钟极简上手指南

欢迎使用 **OpenFilm AI 剪辑工作台（`@OpenFilmCut`）**！本工具将网页版 Gemini 与你电脑上的 **OpenFilm 桌面版（0.5.7 / 0.5.8）** **原地直连**，零拷贝秒开工程，绑定一次即可直接用自然语言让 Gemini 看懂画面与节奏、自动剪辑并实时推送到桌面版时间线。

## 一、准备工作（仅需 2 项）

1. **安装 OpenFilm 桌面版 `0.5.8`（兼容 `0.5.7`）**
   - 请先安装并至少打开过一次 OpenFilm 桌面版（工作台会自动复用其内置的 Node 与 FFmpeg 运行环境）。
2. **准备免费 ngrok 账号（用于网页版 Gemini 的固定 HTTPS 连接）**
   - 访问 [https://dashboard.ngrok.com/signup](https://dashboard.ngrok.com/signup) 免费注册登录。
   - **复制纯 Token 指引**：登录 ngrok 后默认会进入 `Quickstart` 页（其中的命令行带有前缀），请点击左侧菜单 **`Getting Started → Your Authtoken`**（或直达 [Your Authtoken 页面](https://dashboard.ngrok.com/get-started/your-authtoken)），仅复制纯 Token 字符串（**不要带 `ngrok config add-authtoken` 前缀**）。
   - *老用户福利*：若本机已有 `ngrok.yml`，工作台会自动检测并提供 **「一键导入」**。

*（如果使用本地 Claude Code / Cursor / Codex，完全无需 ngrok，直接挂载免隧道 stdio MCP：`node scripts/ofc.mjs mcp --project <工程目录>`。）*

## 二、下载与启动

### 方式 A：普通创作者（推荐 · 成品发行包 ZIP）
1. 下载最新发行包 `openfilm-ai-workbench-0.4.0.zip` 并**完整解压**到本地目录（切勿在压缩包预览窗口直接双击）。
2. 双击根目录主启动器（兼容老入口 `用 Gemini 剪辑工程.cmd/.command`）：
   - **Windows**：双击 **`OpenFilmCut.cmd`**
   - **macOS**：双击 **`OpenFilmCut.command`**

### 方式 B：开发者或 AI Agent 源码部署
```bash
git clone https://github.com/27hp/openfilm-mcp-gemini.git
cd openfilm-mcp-gemini
npm run onboard
```
（仅做环境自检运行 `npm run onboard -- --check-only`；全程绝不会在对话中索要任何密码或 Token。）
> **Windows PowerShell 执行策略拦截提示**：若在 Windows PowerShell 运行 `npm` 报错拦截 `npm.ps1`（`PSSecurityException`），请改用 `npm.cmd run onboard`、`node scripts/onboard.mjs`，或直接双击根目录的 **`OpenFilmCut.cmd`**。

## 三、首次绑定 `@OpenFilmCut`（全局只需 1 次，30 天免重绑）

1. **选择 OpenFilm 工程**
   - 点击本机工程卡片，或粘贴工程文件夹 / `film.html` 路径，**`<0.3 秒` 零拷贝原地直连打开**（全面支持工程内 `assets/` 素材与 OpenFilm 已授权的本地外链素材）。
2. **一键配好 ngrok（仅首次）**
   - 如提示缺少 ngrok，点击 **「一键下载并校验官方 ngrok」**；
   - 点击 **「检测到本机已有 ngrok 配置 · 一键导入」** 或 **「打开本机安全输入框」**，粘贴从 ngrok 左侧菜单 **`Getting Started → Your Authtoken`** 复制的纯 Authtoken 保存（不要带 `ngrok config add-authtoken` 前缀；由 Windows DPAPI / macOS 钥匙串加密存储；自定义域名保持留空即可）。
3. **开启连接并预热一次浏览器域名**
   - 保持勾选 **「记住本机 Gemini 授权（最长 30 天）」**，点击 **「立即开启本次连接」**。
   - 在登录 Gemini 的**同一浏览器**中点开页面提示的公网根域名预热链接，如看到 ngrok 提示页点一次 **`Visit Site`**，出现就绪页面后关闭该标签页。
4. **绑定网页版 Gemini（只需绑这一次）**
   - 确认已在 `https://gemini.google.com/devmode` 开启 **Developer Mode**。
   - 复制本页的 **`MCP Server URL`**（`https://.../project/mcp`）。
   - 打开 **Gemini 连接器**（`https://gemini.google.com/customize/connectors`）→ `+ Custom`，粘贴地址直接点 **「下一个 / Next」**（OAuth 2.1 DCR 自动注册，默认无需展开 `Additional settings` 填写 Client ID 与回调）。
   - 在等待页点击 **「到本机工作台确认工程授权」**，回本页点击确认按钮，再回 Gemini 保存为 **`OpenFilmCut`**。

## 四、日常剪辑与无缝切换工程

1. **看画面/听节奏与对话剪辑（网页版 Gemini 主通道）**：
   - **重要说明**：网页版 Gemini 会剥离 MCP `image` 图像块（`get_visual_preview` 原生看图仅适用于 Claude Code / Cursor / Codex 等本地 MCP 客户端），因此**网页版 Gemini 看画面的主通道是「工作台导出关键帧 / 成片拼图 → 拖入 Gemini 对话框」**：
     - **剪前看素材 3 步闭环**：① 点击工作台 **「生成关键帧并打开文件夹」** → ② 在弹出的文件夹按 `Ctrl+A` / `Cmd+A` 全选拖入 Gemini 对话框 → ③ 点击 **「复制附图说明」** 粘贴到输入框。
     - **发起剪辑**：在输入框带上 `@OpenFilmCut` 发送剪辑要求；弹出 `submit plan` 提示卡时选择 **「始终允许」**，预检通过后自动**原地写入真实工程并实时刷新 OpenFilm 桌面版**。
     - **剪后审成片**：每轮写入后，可在 **「剪后成片审片」** 卡片选择 `6 帧（快速）` / `12 帧（标准）` / `24 帧（精细）` 导出合成成片拼图并拖入 Gemini 对话框，让 AI 对照真实字幕、转场与混音波形审片微调。
2. **无缝切换新工程**：
   - 点左上角 **「← 切换工程」** 选下一个工程，30 天授权会自动续连，无需去 Gemini 重绑，直接 `@OpenFilmCut` 就能继续剪！
3. **无损安全与一键撤销**：
   - 原地直连自带 `rev` 乐观锁与原子落盘；任何不满意的 AI 修改，直接在 OpenFilm 桌面版按 **`Ctrl+Z`（Mac 按 `Cmd+Z`）** 或打开 **「版本历史」** 即可一键回退，全程无损保护。

## 五、常见问题速查

- **Windows PowerShell 运行 `npm` 报错拦截 `npm.ps1`（`PSSecurityException`）？** 改用 `npm.cmd run onboard`、`node scripts/onboard.mjs`，或直接双击 `OpenFilmCut.cmd`。
- **遇到 409「请先提交 Gemini 回调」兜底页？** 保留该页面，回到 Gemini 连接器弹窗展开 **`Additional settings`** 点击 `Copy redirect URI`，再回到本机工作台底部展开 **「高级选项 → 兼容选项」**（遇到 409 时工作台也会自动展开），粘贴回调 URI 并点击「提交回调」，随后刷新 409 页面继续确认。
- **遇到 400 请求不匹配 / Client ID 报错？** 若你在 Gemini 展开了 `Additional settings` 手动配置，请将 `Client ID` 填为固定值 **`openfilm-project`**（`Client secret` 留空），或直接清空 `Client ID` 走自动注册。
- **Gemini 连接器提示 `Account linking is required`？** 请在登录 Gemini 的同一浏览器打开一次你的 `https://xxxx.ngrok-free.dev/`，点一次 **`Visit Site`** 后回 Gemini 重试。
- **提示 `ERR_NGROK_108` / `ERR_NGROK_334`？** 免费版 ngrok 同一时刻仅允许 1 个在线隧道，请关闭其他终端手动运行的 `ngrok` 后点「重新连接」。
- **开启系统代理报 `ERR_NGROK_9009`？** 请通过工作台启动连接（已自动隔离代理环境变量），不要在命令行手动起 ngrok。
- **素材路径或原视频会上传到云端吗？** 不会。MCP 仅传输脱敏相对路径与时间线结构，本机绝对路径与原视频始终留在本机。
