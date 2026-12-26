[English](README.md) | 简体中文

# OpenFilmCut · OpenFilm AI 剪辑工作台 v0.4.0

> 👉 **新手必看（高清图文版）**：首次配置与实战剪辑请直接阅读 **[4 步图文实战上手指南（docs/QUICKSTART.md）](docs/QUICKSTART.md)**（English Illustrated Guide: **[docs/QUICKSTART.en.md](docs/QUICKSTART.en.md)**）

让 **网页版 Gemini（`@OpenFilmCut`）** 或 **本地 AI 编程助手（Claude Code / Cursor / Codex）**，以「**原地直连真实工程 + 双通道视觉看图听音 + 自动直推桌面版**」的方式，直接操控本机 **OpenFilm 0.5.7 / 0.5.8 桌面版** 完成剪辑、配乐与 HTML/Canvas 代码动效创作。

---

## v0.4.0 核心亮点

- **零拷贝原地直连（`<0.3s` 秒开）**：彻底告别耗时占空间的副本拷贝！工作台直接绑定本机真实 OpenFilm 工程，每次写入带 `rev` 乐观锁与原子校验，全程由 **OpenFilm 桌面版自动版本历史存档 + `Ctrl+Z` / `Cmd+Z` 一键撤销**双重无损保护。
- **居中单栏 3 步极简工作台 + 步骤内嵌图文指南**：
  - 全新聚焦式居中单栏流（**连接 Gemini → 确认授权 → 开始剪辑**），**每个步骤卡片底部均内嵌对应环节的折叠图文指南**（默认收起，随时点开看大图），底部统一收纳「高级选项与连接诊断」。
  - **「剪前 · 导素材」/「剪后 · 看成片」双模式无缝切换**：剪前一键导出素材关键帧拼图与波形/MP3，剪后一键切换导出 6 / 12 / 24 帧合成成片拼图供多轮复查微调。
- **视觉与节奏感知通道（按客户端精准分工）**：
  - **网页版 Gemini 看图主通道（工作台导出 → 拖入对话框）**：由于**网页版 Gemini 会剥离 MCP `image` 图像块**，网页版看素材与审成片的主通道是在工作台「剪前 · 导素材」导出 1～36 帧标秒 PNG 拼图、鼓点波形与 `.mp3` 配乐/口播，或在「剪后 · 看成片」导出 6 / 12 / 24 帧合成成片拼图，按 `Ctrl+A` / `Cmd+A` 拖入 Gemini 对话框并粘贴附图说明。
  - **本地 MCP 原生看图（`get_visual_preview`）**：**Claude Code / Cursor / Codex** 等本地 MCP 客户端保留原生图像块，可直接调用 `get_visual_preview` 按需查看成片拼图或素材雪碧图，无需手动传图。
- **极简高频 MCP 协议**：`get_project_summary` 单次摘要内联 `tracks`，`submit_plan` 写入后直返最新 `rev` 与成片时长，大幅减少多轮对话的往返耗时。
- **自动注册免填客户端 ID（30 天免重绑续连）**：内置 OAuth 2.1 DCR 动态注册，粘贴 MCP 地址后**客户端 ID 留空直接点下一步**即可完成绑定；跨工程切换自动续连，无需反复解绑重配。
- **主流桌面伴侣双主题 UI + 纯 ASCII 启动器**：自适应深浅双主题（`prefers-color-scheme`）、顶部 `🌐 EN / 中文` 无刷新切换与错误实时重译、侧滑帮助抽屉与双语架构图、跨代码页零乱码启动器 `OpenFilmCut.cmd` / `OpenFilmCut.command`。

---

## 快速上手（Windows 10/11 & macOS）

### 前置准备

1. 已安装 **OpenFilm 0.5.7 或 0.5.8 桌面版**（Windows 默认 `C:\Program Files\OpenFilm`，macOS 默认 `/Applications/OpenFilm.app`，工作台直接复用其自带的 Node 与 FFmpeg 运行时）。
2. 如使用 **网页版 Gemini**：
   - 准备免费 **[ngrok](https://dashboard.ngrok.com/) Authtoken**（由 Windows DPAPI 或 macOS 钥匙串加密保存）。*注意：登录 ngrok 后默认进入 `Quickstart` 页，请点击左侧菜单 **`Getting Started → Your Authtoken`** 复制纯 Token（不要带 `ngrok config add-authtoken` 命令前缀）。*
   - 前往 `https://gemini.google.com/devmode` 开启 **Developer Mode**（解锁 `+ Custom` 连接器入口）。
3. 如使用 **本地 stdio MCP**（Claude Code / Cursor / Codex）：**无需 ngrok，零隧道直连！**

### 方式 A：双击启动桌面伴侣（网页版 Gemini）

- **成品发行包 ZIP**：完整解压后双击根目录主启动器（兼容老入口 `用 Gemini 剪辑工程.cmd/.command`）：
  - **Windows**：双击 **`OpenFilmCut.cmd`**
  - **macOS**：双击 **`OpenFilmCut.command`**
- **源码部署**：
  ```bash
  npm run onboard
  ```
  （仅做环境自检不启动界面：`npm run onboard -- --check-only`）
  > **Windows PowerShell 执行策略提示**：若 Windows PowerShell 报错拦截 `npm.ps1`（`PSSecurityException`），请改用 `npm.cmd run onboard`、`node scripts/onboard.mjs`，或直接双击 `OpenFilmCut.cmd`。

随后在居中单栏工作台按 3 步完成连接与剪辑（完整截图详解见 **[docs/QUICKSTART.md](docs/QUICKSTART.md)**）：
1. **选择工程**：点击本机 OpenFilm 工程卡片，或粘贴工程文件夹 / `film.html` 路径，`<0.3s` 原地秒开。
2. **首次绑定 `@OpenFilmCut`（免填客户端 ID）**：缺少通道时一键安装校验官方 ngrok，在本机安全弹窗加密保存从 `Getting Started → Your Authtoken` 复制的纯 Authtoken，点击「开启连接」。复制 `MCP Server URL` 到 Gemini `Customize → Connectors → + Custom`，**客户端 ID 留空直接点「下一个 / Next」**，回本机点击「确认授权」，自动预填名称 **`OpenFilmCut`** 保存即可（默认记住 30 天免重绑）。
   - *旧令牌 401 / 409 / 手动兼容提示*：若遇到 **409 回调提示页**、旧连接器 `401` 或需手动配置，请展开工作台底部的 **「高级选项与连接诊断」**（遇 409 自动展开）；手动模式下在 Gemini 展开 `Additional settings` 将 `Client ID` 填为固定值 **`openfilm-project`**（密钥留空），复制 `Redirect URI` 粘贴到本机「兼容选项」提交即可。
3. **剪前导素材看图、直推桌面版与剪后看成片**：由于网页版 Gemini 会剥离 MCP `image` 图像块，剪前在 **「剪前 · 导素材」** 点击「导出关键帧与音频」→ `Ctrl+A` / `Cmd+A` 全选拖入 Gemini 对话框 → 复制粘贴附图说明并 `@OpenFilmCut` 提需求；弹出 `submit plan` 提示时点 **「始终允许」** 原地直推 OpenFilm 桌面版；剪后切到 **「剪后 · 看成片」** 按 6 / 12 / 24 帧导出合成拼图拖回同一对话复查精修。*（每个步骤卡片底部均内嵌对应图文教程，随时可点开看大图。）*

### 方式 B：本地免隧道 stdio MCP（Claude Code / Cursor / Codex）

```bash
node scripts/ofc.mjs mcp --project <OpenFilm工程目录>
```

提供 5 项标准 MCP 工具：
- `get_project_summary`：单次读取工程元信息、素材列表、内联时间线 `tracks`、当前 `rev` 与支持能力。
- `get_timeline`：按需刷新最新时间线与 `rev`。
- `get_visual_preview`：只读渲染视觉预览图（`mode: "timeline"` 查看成片拼图，`mode: "assets"` 查看素材雪碧图；仅适用于 Claude Code / Cursor / Codex 等本地 MCP 客户端，网页版 Gemini 会剥离 MCP 图像块，请使用工作台拼图导出）。
- `validate_plan`：用 OpenFilm 原生引擎预检 `openfilm_plan:1` 方案。
- `submit_plan`：原地写入并推送至 OpenFilm 桌面版，直接返回更新后的 `rev`。

---

## 支持的剪辑与动效能力（`openfilm_plan: 1`）

- **全功能时间线编辑**：剪切、分割、移位、变速、音量包络、淡入淡出、`fit: "cover"`、画幅切换（横屏/竖屏/方屏）。
- **内置转场与标题**：OpenFilm 原生转场（`cut-*` / `dip-*` / `move-*` / `dissolve`）与动画字幕标题（`op: "text"`）。
- **内置 CC0 音效与配乐库**：中英文检索并自动导入 OpenFilm 内置 **5,792 种 CC0 音效 + 1,239 首 CC0 配乐**（`op: "sfx"` / `op: "library"`）。
- **代码动效层**：离线 HTML / CSS / SVG / Canvas 2D / WebGL 动效页面（`op: "page"`，`window.film` 协议）。

---

## 安全与隐私边界

- **素材不离本机**：MCP 仅发送脱敏相对路径（如 `assets/clip.mp4`）、时长与时间线结构，绝不泄露本机绝对路径或上传原视频（除非主动附带关键帧或按需调用 `get_visual_preview`）。
- **系统级凭据加密**：ngrok Authtoken 仅通过 Windows DPAPI 或 macOS 登录钥匙串加密存储，绝不落盘至仓库。
- **严格 CSP 与本机隔离**：网页控制台启用 `Content-Security-Policy: default-src 'self'`、会话随机 `x-local-key` 校验且仅监听 `127.0.0.1`。
- **原地无损保护**：强制 `rev` 版本核对、完整预检、原子落盘，并由 OpenFilm 桌面版自动版本历史与 `Ctrl+Z` / `Cmd+Z` 托底。

---

## 测试与打包

```bash
# 核心门禁（i18n 词典、核心协议、选择页与 OAuth）
node --test --test-concurrency=1 tests/i18n.test.mjs tests/core.test.mjs tests/city-cut.test.mjs tests/workbench-oauth.test.mjs

# 常规单元测试
npm test

# 完整 Gemini MCP / OAuth / 关键帧 / 自动直推回归
npm run test:gemini

# 构建含 UTF-8 文件名与 Unix 0755 权限位的成品 ZIP（../dist/openfilm-ai-workbench-0.4.0.zip）
npm run package
```

## 目录说明

| 路径 | 内容 |
|---|---|
| `OpenFilmCut.cmd` / `OpenFilmCut.command` | 跨代码页纯 ASCII 主启动器（Windows & macOS，兼容旧中文快捷入口） |
| `src/city-cut.mjs` / `src/project-assistant.mjs` | 工程选择页、原地会话控制器与伴侣工作台服务 |
| `src/in-place-session.mjs` / `src/auto-apply.mjs` | 零拷贝原地直连、原子落盘与 OpenFilm 桌面版直推 |
| `src/i18n/` | 零依赖国际化运行库（内置 `en` / `zh-CN` 及 `ja`/`ko`/`es` 槽位） |
| `src/mcp-local.mjs` / `scripts/ofc.mjs` | OAuth 2.1 HTTPS MCP 桥接与本地免隧道 stdio MCP 入口 |
| `src/keyframes.mjs` / `src/preview-sheet.mjs` | 可调 1～36 帧高清拼图、波形/MP3 导出与成片审片拼图 |
| `src/library-audio.mjs` | OpenFilm 内置 CC0 音效与配乐中英文检索桥接 |
| `plugin/web-ai-bridge/` | `openfilm_plan:1` 协议编译器与 OpenFilm 原生操作适配 |
| `scripts/onboard.mjs` / `scripts/package.mjs` | 首次部署/自检工具与零依赖 ZIP 打包器 |
| `docs/` | 中英文 4 步图文实战上手指南（`QUICKSTART.md` / `QUICKSTART.en.md`）、协议说明与提示词模板 |

## 联系作者

- **开源仓库（欢迎点 Star 支持）**：[https://github.com/27hp/openfilm-mcp-gemini](https://github.com/27hp/openfilm-mcp-gemini)
- **问题反馈与建议（GitHub Issues）**：[https://github.com/27hp/openfilm-mcp-gemini/issues](https://github.com/27hp/openfilm-mcp-gemini/issues)
- **作者 GitHub 主页**：[@27hp](https://github.com/27hp)

## 许可证

MIT
