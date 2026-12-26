[English](QUICKSTART.en.md) | 简体中文 · [返回项目主页](../README.zh-CN.md)

# OpenFilmCut v0.4.0 · 4 步图文实战上手指南

欢迎使用 **OpenFilm AI 剪辑工作台（`@OpenFilmCut`）**！工作台采用**居中单栏 3 步极简设计**，将网页版 Gemini 与你电脑上的 **OpenFilm 桌面版（0.5.7 / 0.5.8）** **零拷贝原地直连**（`<0.3 秒` 秒开工程）。全局只需绑定一次连接器，即可让 Gemini 看懂画面与音乐节奏、自动剪辑并实时直推到桌面版时间线。

> 💡 **工作台内嵌同款图文提示**：本指南中的关键操作截图同样内嵌在本机工作台**每个步骤卡片的底部**（默认收起，剪辑时随时点开即可对照看大图）。

---

## 启动前准备与下载

- **前置软件**：请先安装并至少打开过一次 **OpenFilm 桌面版 `0.5.8`（兼容 `0.5.7`）**——工作台会自动复用其内置的 Node.js 与 FFmpeg 运行时，无需额外装环境。
- **方式 A · 成品发行包 ZIP（推荐普通创作者）**：将 `openfilm-ai-workbench-0.4.0.zip` **完整解压**到本地文件夹（切勿在压缩包预览窗口直接运行），双击根目录启动器：
  - **Windows**：双击 **`OpenFilmCut.cmd`**（兼容旧入口 `用 Gemini 剪辑工程.cmd`）
  - **macOS**：双击 **`OpenFilmCut.command`**
- **方式 B · 源码部署（开发者 / AI Agent）**：
  ```bash
  git clone https://github.com/27hp/openfilm-mcp-gemini.git
  cd openfilm-mcp-gemini
  npm run onboard
  ```
  *（仅做环境自检不启动界面：`npm run onboard -- --check-only`；全程绝不会在终端或对话中索要任何账号密码与 Token。）*
  > **Windows PowerShell 执行策略拦截提示**：若在 Windows PowerShell 运行 `npm` 报错拦截 `npm.ps1`（`PSSecurityException`），请改用 **`npm.cmd run onboard`**、**`node scripts/onboard.mjs`**，或直接双击根目录的 **`OpenFilmCut.cmd`**。

*(注：若你使用 **Claude Code / Cursor / Codex** 等本地客户端，完全无需 ngrok 隧道，直接挂载本地 stdio MCP 即可：`node scripts/ofc.mjs mcp --project <工程目录>`。)*

---

## 第 1 步 · 本机环境与 ngrok 通道（仅首次配置 1 次）

网页版 Gemini 需要通过固定的 HTTPS 地址访问本机工作台，首次使用只需 1 分钟配好免费 [ngrok](https://dashboard.ngrok.com/signup) 通道：

1. **一键体检与安装通道**：启动工作台并点选任意本机 OpenFilm 工程卡片（`<0.3s` 原地秒开）。若本机尚未安装官方 ngrok，点击工作台第 1 步卡片中的 **「安装本机通道」**（自动下载官方 ngrok 并校验数字签名与 SHA-256）；若检测到本机已有 `ngrok.yml`，可直接点击 **「一键导入」**。
2. **获取纯 Authtoken（切勿带命令前缀）**：
   - 注册并登录 [ngrok 控制台](https://dashboard.ngrok.com/) 后，默认会停在 `Quickstart` 引导页。请点击左侧菜单栏的 **`Getting Started → Your Authtoken`**（或直达 [Your Authtoken 页面](https://dashboard.ngrok.com/get-started/your-authtoken)）：

   ![在 ngrok 左侧菜单点击 Getting Started → Your Authtoken](../src/guide-assets/ngrok-menu.webp)

   - 在 `Your Authtoken` 页面顶部点击 **`Copy`** 按钮，**仅复制纯 Token 字符串**（不要复制下方带有 `ngrok config add-authtoken` 前缀的命令行）：

   ![点击 Copy 仅复制纯 Authtoken 字符串](../src/guide-assets/ngrok-token.webp)

3. **加密保存到本机系统凭据库**：
   - 回到本机工作台点击 **「配置 ngrok Token」**，在弹出的系统原生安全输入框中粘贴纯 Token 并点击 **「加密保存」**（由 Windows DPAPI 或 macOS 登录钥匙串加密存储，绝不写入项目目录；免费版已自动分配静态域名，自定义域名保持留空即可）。

   ![在本机安全凭据弹窗粘贴纯 Authtoken 并加密保存](../src/guide-assets/ngrok-dialog.webp)

---

## 第 2 步 · 30 秒绑定网页版 Gemini（自动注册，零手动回调）

只需绑定这一次，默认记住 **30 天本机授权**，后续换工程也会自动续连：

1. **开启连接并激活一次通道**：
   - 双击 **`OpenFilmCut.cmd`**（macOS 双击 **`OpenFilmCut.command`**）→ 点击工程卡片原地秒开 → 点击 **「开启连接」** 生成专属 **`MCP Server URL`**（`https://.../project/mcp`），点击右侧一键复制。
   - *首次免费域名预热*：在已登录 Gemini 的**同一浏览器**点一次工作台提示的「首次连接请先点此激活通道」，如看到 ngrok 提示页点一次 **`Visit Site`**，显示网关就绪后即可关闭该标签页。
2. **打开 Gemini 自定义连接器入口**：
   - 前往 Gemini 左侧或设置中的 **`Customize → Connectors`**（直达 `https://gemini.google.com/customize/connectors`），点击右上角的 **`+ Custom`**。
   - *看不到 `+ Custom` 按钮？* 请先访问 **`https://gemini.google.com/devmode`** 开启 **Developer Mode** 开关，刷新连接器页面即可看到。

   ![在 Gemini Customize → Connectors 页面点击右上角 + Custom](../src/guide-assets/gemini-entry.webp)

3. **粘贴地址、留空客户端 ID 直接下一步**：
   - 将复制的 **`MCP Server URL`** 粘贴到地址栏，**客户端 ID（Client ID）与密钥全部留空（无需展开其他设置）**，直接点 **「下一个 / Next」** 走 OAuth 2.1 自动注册。
   - 在弹出的风险提示框勾选确认，点击 **`Connect`**：

   ![勾选风险确认并点击 Connect 连接自定义 MCP 服务](../src/guide-assets/gemini-connect.webp)

4. **本机确认授权并保存为 `OpenFilmCut`**：
   - 浏览器跳转到授权等待页时，切回（或点击链接打开）本机工作台第 2 步卡片，点击 **「确认授权」**；随后在 Google 授权确认页点击 **`Agree and continue`**：

   ![本机点击确认授权后在 Google 弹窗点击 Agree and continue](../src/guide-assets/gemini-agree.webp)

   - 回到 Gemini 保存弹窗，确认已自动同步 5 项工具（`get_project_summary`、`get_timeline`、`validate_plan`、`get_visual_preview`、`submit_plan`），名称自动预填（或填写）为 **`OpenFilmCut`**，点击 **`Connect`** 完成保存！

   ![确认 5 项 MCP 工具已同步并保存为 OpenFilmCut](../src/guide-assets/gemini-save.webp)

---

## 第 3 步 · 剪前看图听音与直推桌面版

> **为什么需要导素材拖入？** 网页版 Gemini 会自动剥离 MCP 协议返回的 `image` 图像块（`get_visual_preview` 原生看图仅适用于 Claude Code / Cursor / Codex 等本地 MCP 客户端）。因此，**网页版 Gemini 看画面与听节奏的主通道是工作台「剪前 · 导素材」**：

1. **剪前导出关键帧拼图与音频**：
   - 在本机工作台第 3 步确认处于 **「剪前 · 导素材」** 标签页，点击 **「导出关键帧与音频」**（可按需展开「参数 ▾」调整 1～36 帧密度与波形 / `.mp3` 提取模式）。
   - 导出完成后会自动弹出文件夹：按 **`Ctrl+A`**（Mac 按 **`Cmd+A`**）全选高清标秒 PNG 拼图与 MP3 音频，**直接拖入网页版 Gemini 对话框**。
   - 点击工作台的 **「复制附图说明」** 粘贴到输入框，再输入 **`@OpenFilmCut`**（从弹出菜单点选挂载连接器）并写下你的剪辑、卡点、字幕、CC0 配乐音效或 HTML 动效需求。
2. **点「始终允许」原地直推 OpenFilm 桌面版**：
   - Gemini 读取时间线并在后台完成 `validate_plan` 预检后，会在聊天框弹出 **`submit plan`（`submit_plan`）** 权限询问卡。
   - 点击 **「始终允许」**（推荐）：方案立即**原地原子写入真实工程，并实时刷新到本机 OpenFilm 桌面版时间线**！后续同一对话的多轮精修也将自动直推，无需重复手点。

   ![弹出要允许 Gemini 使用 submit plan 吗时点击始终允许](../src/guide-assets/gemini-allow-submit.webp)

   ![剪辑方案原地写入并实时同步推送至本机 OpenFilm 桌面版](../src/guide-assets/gemini-applied-result.webp)

---

## 第 4 步 · 剪后成片审片与多轮精修

1. **切到「剪后 · 看成片」导出合成画面复查**：
   - 每轮修改直推桌面版后，你不仅可以在 OpenFilm 桌面版直接按空格播放预览，还可以点击工作台顶部的绿色提示条或切换到 **「剪后 · 看成片」** 标签页。
   - 按需选择 **`6 帧`**（快速扫视）、**`12 帧`**（标准审片）或 **`24 帧`**（精细卡点），点击 **「导出成片拼图」**——工作台会调用 OpenFilm 真实渲染当前时间线（包含字幕排版、转场瞬间、HTML/Canvas 代码动效与底部混音波形）。
   - 将导出的成片拼图拖回**同一个 Gemini 对话框**（配合「复制说明」），让 Gemini 亲眼检查字幕有没有遮挡、转场是否顺滑、节奏是否对齐，实现「剪辑 → 审片 → 精修」多轮闭环！
2. **无缝换工程 & 无损撤销保护**：
   - **跨工程免重绑**：点击左上角 **「← 切换工程」** 选择另一个工程，30 天有效期内会自动续连 `@OpenFilmCut`，直接在 Gemini 新对话 `@OpenFilmCut` 即可开剪。
   - **双重无损回退**：每次写入均受 `rev` 乐观锁保护；若对某轮 AI 修改不满意，可点击工作台顶部的 **「撤销上次 AI 修改」**，或直接在 OpenFilm 桌面版按 **`Ctrl+Z`（Mac 按 `Cmd+Z`）** / 打开 **「版本历史」** 一键回退。
   - **随手查看内嵌大图教程**：工作台每个步骤卡片底部均内嵌了与当前环节对应的图文折叠指南（默认收起），忘记操作位置时点开即可对照大图。

---

## 常见问题与兼容排障

- **Windows PowerShell 运行 `npm` 提示禁止执行脚本（`PSSecurityException`）？**
  请改用 `npm.cmd run onboard`、`node scripts/onboard.mjs`，或直接双击根目录的 `OpenFilmCut.cmd`。
- **以前绑过的旧连接器提示 `401` / 令牌失效，或工具未同步？**
  点击工作台提示条的「展开排障」或底部 **「高级选项与连接诊断」**：前往 Gemini 连接器页对 `OpenFilmCut` 点一次重新关联（或删除后用当前 `MCP Server URL` 重新添加），在本机点一次「确认授权」即可恢复 30 天直连；若显示待同步工具，打开 `https://gemini.google.com/devmode` → `Tool schemas` 点一次 **`Sync schema`**。
- **遇到 HTTP `409`「请先提交 Gemini 回调」或 HTTP `400` 手动模式报错？**
  默认把 Gemini 的 `Client ID` 留空即可走自动注册。若网络/环境触发 409 或需手动兼容配置，请展开工作台底部的 **「高级选项与连接诊断 → 兼容选项」**（遇 409 时会自动展开）：在 Gemini 连接器弹窗展开 `Additional settings`，手动模式下将 `Client ID` 固定填为 **`openfilm-project`**（密钥留空），点击 `Copy redirect URI` 粘贴回本机工作台点击 **「提交回调」**，再刷新授权页即可。
- **Gemini 连接时提示 `Account linking is required`？**
  请在登录 Gemini 的**同一浏览器**先点开一次你的 `https://xxxx.ngrok-free.dev/` 根域名链接，在 ngrok 提示页点击一次 **`Visit Site`** 后再回 Gemini 连接。
- **提示 `ERR_NGROK_108` / `ERR_NGROK_334` 或代理报错 `ERR_NGROK_9009`？**
  免费版 ngrok 同一时刻仅限 1 条在线隧道，请关闭其他终端手动运行的 `ngrok` 后点「重新连接」；开启系统代理时请务必通过工作台按钮启动连接（工作台已自动隔离系统代理环境变量）。
- **我的原视频和本地路径会上传到云端吗？**
  **绝不会自动上传。** MCP 协议仅传输脱敏后的相对路径（如 `assets/clip.mp4`）、时长与时间线 JSON 结构；本机绝对路径与原始音视频文件始终留在本机。
