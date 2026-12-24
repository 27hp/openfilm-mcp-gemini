# OpenFilm × 网页版 Gemini AI 剪辑工作台 · 内测部署与极简使用指南

欢迎参与 **OpenFilm AI 剪辑工作台（`@OpenFilmCut`）** 内测！本工具将网页版 Gemini 与你电脑上的 **OpenFilm 桌面版（0.5.7 / 0.5.8）** 直连，无需复杂配置，绑定一次即可直接用自然语言让 Gemini 看懂你的工程素材、自动粗剪并实时推送到桌面版时间线。

## 一、 准备工作（仅需 2 项）

1. **安装 OpenFilm 桌面版 `0.5.8`（兼容 `0.5.7`）**
   - 请先在电脑上安装并至少打开过一次 OpenFilm 桌面版（工具会自动复用 OpenFilm 内置的 Node 与 FFmpeg 运行环境）。
2. **准备一个免费 ngrok 账号（用于生成固定 HTTPS 连接地址）**
   - 访问 [https://dashboard.ngrok.com/signup](https://dashboard.ngrok.com/signup) 免费注册登录（支持 Google / GitHub 一键登录）。
   - 登录后打开左侧 **Your Authtoken** 页面（[https://dashboard.ngrok.com/get-started/your-authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)）备用。
   - *老用户福利*：如果你电脑上以前装过并用过 ngrok（本机已有 `ngrok.yml`），工作台会自动检测并提供**「一键导入」**，连复制粘贴都省了！

## 二、 下载与启动（全程只认 1 个入口）

### 方式 A：普通创作者（推荐 · 下载成品发行包 ZIP）
1. 前往项目 GitHub Releases 页面下载最新成品包 `openfilm-ai-workbench-v0.3.x.zip`（地址：[https://github.com/27hp/openfilm-mcp-gemini/releases](https://github.com/27hp/openfilm-mcp-gemini/releases)），解压到任意本地目录（Windows 请务必**先完整解压**，不要在压缩包预览窗口里直接双击）。
2. 打开解压后的文件夹，根目录极其干净，**永远只双击这一个文件**：
   - **Windows 用户**：双击 **`用 Gemini 剪辑工程.cmd`**
   - **macOS 用户**：双击 **`用 Gemini 剪辑工程.command`**

### 方式 B：开发者或使用 AI Agent（Codex / Claude Code / Cursor）拉取源码部署
如果你是直接从仓库源码克隆部署：
```bash
git clone https://github.com/27hp/openfilm-mcp-gemini.git
cd openfilm-mcp-gemini
npm run onboard
```
（直接把仓库地址发给你的本地 AI Agent，它会自动读取根目录 `AGENTS.md` 并执行 `npm run onboard` 完成环境自检、ngrok 下载与工作台启动；全程绝不会在聊天框向你索要任何密码或 Token。）

## 三、 首次绑定 `@OpenFilmCut`（全局只需做 1 次，30 天免重绑！）

双击启动后会自动打开本机浏览器页面，按屏幕引导花 1 分钟完成首次绑定：

1. **选一个要剪的 OpenFilm 工程**
   - 直接点击页面上的最近工程卡片，或点「选择文件夹」选中你的 OpenFilm 工程目录（全面支持工程内 `assets/` 素材、`lib/` 等代码动画模块、桌面版自动产生的 NTFS 硬链接素材及 OpenFilm 已授权的本地外链素材）。
2. **一键配好 ngrok（仅首次需要）**
   - 若页面提示缺少 ngrok 组件，点 **「一键下载官方 ngrok」**；
   - 若页面显示 **「检测到本机已有 ngrok 配置 · 一键导入」**，直接点一下即可完成系统级加密导入；如果是新注册账号，点 **「打开本机安全输入框」**，把刚才 ngrok 网页上的纯 Authtoken 字符串粘贴进去点保存（*下方折叠的「高级选项：指定自定义 ngrok 域名」保持留空即可，免费版已自动启用你的专属静态域名*）。
3. **开启连接并预热一次浏览器域名（关键防卡步！）**
   - 保持勾选 **「记住本机授权（最长 30 天）」**，点击 **「立即开启本次连接」**。
   - **首次必做（防免费版 ngrok `ERR_NGROK_6024` 拦截）**：在你登录 Gemini 的**同一个浏览器**中，先点一下页面上的公网根地址预热链接（或在地址栏打开 `https://你的域名.ngrok-free.dev/`）：如果看到 ngrok 蓝色安全提示页，点一次 **`Visit Site`**（写入免拦截 Cookie，看到中文就绪提示后关掉该标签页即可）。
4. **绑定网页版 Gemini（全局仅需绑这 1 次！）**
   - 复制工作台生成的 `https://xxxx.../project/mcp` 完整地址。
   - 打开网页版 Gemini（或 `https://gemini.google.com/devmode` 自定义 MCP 连接器设置），新建自定义连接器：
     - 名称填：`OpenFilmCut`
     - MCP Server URL 粘贴刚才复制的 `https://xxxx.../project/mcp` 地址
     - 点击连接 / Connect（如弹出信任提示点 `Agree and continue`），在等待页点击 **「到本机工作台确认工程授权」** 跳回本机页面，再点击一次醒目的 **「确认本次 Gemini 工程授权」** 按钮。

## 四、 日常剪辑与切换工程（零重绑、极简工作流）

首次绑定完成后，你以后的日常剪辑流程只有两步：

1. **对话剪辑**：在 Gemini 聊天框输入 `@OpenFilmCut`，直接说你的剪辑需求（例如：`@OpenFilmCut 先读取当前工程摘要和时间线，帮我按节奏挑出精彩镜头剪成 15 秒粗剪`）。方案通过预检后会自动同步并唤醒你电脑上的 **OpenFilm 桌面版**，在桌面版时间线上实时看到成片效果！
   - *需要让 AI 看画面细节或听配乐卡点？* 在本机助手页面点「一键生成关键帧与音频」，把弹出的浓缩雪碧图或音频拖进 Gemini 聊天框即可。
2. **无缝切换新工程**：剪完一个片子想换下一个工程时，直接在本机页面点顶部的 **「切换工程」** 选新工程——工作台会自动释放旧连接并**自动重连新工程**！你**完全不需要**再去 Gemini 里断开重连连接器，直接在 Gemini 新对话里 `@OpenFilmCut` 就能立刻剪新工程！
3. **保存正式成品**：确认剪辑满意后，在本机页面点击 **「另存为正式工程」**，即可保存为干净独立的正式 OpenFilm 工程（原工程全程零修改、100% 安全）。

## 五、 常见问题速查

- **Gemini 添加连接器时报 `Account linking is required` 或拿不到元数据？**

  90% 是因为免费版 ngrok 对新浏览器弹了 `ERR_NGROK_6024` 拦截页。请在**登录 Gemini 的同一个浏览器窗口**新开标签页访问一次你的 `https://xxxx.ngrok-free.dev/`，点一次 **`Visit Site`** 后再回 Gemini 点连接即可。
- **提示 `ERR_NGROK_108` / `ERR_NGROK_334`？**

  免费版 ngrok 同一时刻只允许在线 1 个隧道进程（`1 个在线 agent`）。请确认没有在其他终端手动开着 `ngrok.exe`；若刚切换工程，工作台会自动退避重试，稍等 2 秒即可。
- **开启了系统代理（如 `127.0.0.1:10808`）报 `ERR_NGROK_9009`？**

  请务必通过本工作台按钮启动连接（工作台已自动隔离 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量，避免触发 ngrok 免费版代理限制），不要在带代理环境变量的命令行手动运行 `ngrok`。
- **我的外链原视频或电脑磁盘路径会上传到云端吗？**

  **绝对不会**。发往云端 Gemini 的只有工程内的虚拟相对路径（如 `assets/clip1.mp4`）与时间线结构参数，所有本机绝对路径（如 `D:\...`、`E:\...`）均在本地严格脱敏，且外部源视频全程只读。
