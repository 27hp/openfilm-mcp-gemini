# OpenFilm 2.0 客观事实与已落地索引（按需查阅）

> 本文件仅记录已核实的客观事实、源码路径与当前工作区已落地改动，供其他对话按需查阅调用，不预设决策方向。

## 1. 当前工作区已落地改动（均在工作台根目录）

### P0.4 预览图透传修复与 6 格雪碧图
- **`src/mcp-local.mjs`**：
  - 根因核实：1.0 对 `get_project_summary` 同时返回 `content`（含 `type: "image"`）与 `structuredContent`（纯 JSON）；Google Connected Apps MCP 文档说明暂不支持 `structuredContent` 混用。
  - 当前状态：带图返回（`images.length > 0`）时已省略 `structuredContent`，仅返回 `content: [{ type: 'text', text: JSON.stringify(data) }, { type: 'image', mimeType: 'image/jpeg', data: ... }]`；无图调用保留 `structuredContent`。
  - `data.preview` 包含 `{ image, asset, leftToRightSeconds, grid: '3x2', readingOrder: 'row-major', timestamps }`。
  - `requestTimeout` 已放宽至 `35_000`ms（`src/mcp-oidc.mjs` 回环转发超时放宽至 `30_000`ms）。
- **`src/city-draft.mjs`**：
  - `sampleVideos()` 使用 OpenFilm 随附 `ffmpeg.exe` 抽取 `[0.05, 0.22, 0.40, 0.58, 0.76, 0.93]` 共 6 帧，拼成 3×2 接触表（横屏 `960x360`、竖屏 `540x640`），并通过 `drawtext` 在每格左上角打秒数标签（`1.8s`）；单张超过 72 KiB 自动以 `-q:v 9` 重压一次控制总 Base64 体积。
  - 实测待验证项：真实 Chrome 网页版 Gemini 是否真正消费图片块仍待真人实测。

### P0.1 免网页确认自动应用与桌面版直推
- **`src/auto-apply.mjs`**（新建）：
  - 单文件夹单 Studio 独占：`--auto-apply` 开启且本机 OpenFilm 桌面版（`app: true`）在线时，先停掉副本隔离 Studio，改用桌面版 `~/.openfilm/run.json` 中的 `agentKey` 独占调 `/api/projects/:id`、`/api/plugins/film/projects/:id/edit`、`/api/projects/:id/history/save`（请求体 `{ message }`）、`/api/open`（`now: true` 触发 `focusWindow()`）。无桌面版时降级回隔离 Studio。
  - 串行锁保护提交、撤销与异步 `history/save`；提交前严格校验 `live.input.rev === plan.rev`；遇 `done.rebased` 立刻中止并清空 `lastUndo`；多批写入中途失败用 `restoreOps` + `undo: true` 回滚；`undoLast()` 执行前核验 `live.input.rev === lastUndo.afterRev` 防止覆盖用户手改。
- **`src/project-copy.mjs`**：
  - `prepareProjectCopy()` 预置 `saved/openfilm/text-text/*`（拷贝自 OpenFilm `library/text/text/files/`）与 `transitions/white.html` 并写入 `inputs.json`。
  - `acceptDesktopChanges()` 允许同步桌面版合法修改过的 `film.html`、`captions.vtt`、`.openfilm/settings.json`、`.openfilm/subtitles.json` 哈希，继续拦截符号链接、硬链接、素材篡改和未登记文件。
- **`src/project-assistant.html` / `src/project-assistant.js` / `src/project-assistant.mjs` / `src/mcp-oidc-cli.mjs` / `src/gemini-assistant.mjs` / `src/city-cut.mjs`**：
  - 新增默认勾选的免网页确认开关（`#autoApply`）、「在 OpenFilm 桌面版查看 ↗」（`#desktop`）、「撤销上次 AI 修改」（`#undoAuto`）与网页副本兜底入口（`#editor`）。
  - `src/mcp-oidc-cli.mjs` 顶层保持仅从 `./studio.mjs` 导入 `inspectStudio`（兼容 `tests/remember-local-worker.mjs` 钩子）；`projectBinding()` 哈希公式未改。

### P0.2 & P0.3 协议扩展、能力自省与脱敏精准报错
- **`plugin/web-ai-bridge/core/capabilities.mjs`**（新建）+ **`compile.mjs`** + **`context.mjs`** + **`media.mjs`** + **`spec.mjs`** + **`ui.js`** + **`src/mcp-project.mjs`**：
  - 支持 `fit: "cover" | "contain"`（含 `src/mcp-project.mjs` 新增纯 JS PNG/JPEG/WebP/GIF 宽高探测 `probeImageSize`）、原生 `transition`（`cut-*`、`dip-black`/`dip-white`、`dissolve`/`crossfade`/`move-*`）、原生 `text`（`saved/openfilm/text-text/text.html` + `data-props` + `--clip-length` + 15/8/8 种内置动画与白名单安全校验）及 `volumeKeys`。
  - `get_project_summary` 返回完整 `capabilities`；`validate_plan` 返回脱敏字段级精准错误（`ops[i]...` + 允许枚举），并附加 `durationBefore`、`durationAfter`、`timelineDelta`、`gaps`、`warningCodes`。
  - `context.mjs` 已过滤 `saved/` 与 `transitions/` 内部目录，避免内置资源混入用户 `assets`。

### P0.5 任意 HTML / Web / DOM / SVG / Canvas / WebGL 代码动效（`op: "page"`）与工作台去剪辑化
- **`plugin/web-ai-bridge/core/capabilities.mjs` + `compile.mjs` + `spec.mjs`**：
  - 开放 `{ op: "page", id?, path, html | content, duration?, w?, h?, delete? }`，允许网页版 Gemini 在独立工程副本的 `scenes/`、`mg/`、`titles/`（支持 `.html`/`.htm`/`.js`/`.mjs`/`.css`/`.svg`/`.json`）与 `shared/`（支持 `.js`/`.mjs`/`.css`/`.svg`/`.json`）中任意编写或更新自包含代码，并在同一份 `openfilm_plan` 中用 `insert` 挂载到上层轨道（支持 `mix-blend-mode: screen | plus-lighter | overlay`、`backdrop-filter`、`filter`、`opacity`、`clip-path`、`size`）。
  - 静态校验 OpenFilm 协议 `window.film = { frame(t) { ... } }`（避免缺失协议触发 Studio 15 秒无头浏览器探测超时）、离线自包含边界（允许 W3C SVG `xmlns`，拦截外部 `http/https/ws` CDN）及删除引用完整性；支持纯代码更新方案（`batches.length === 0 && pageWrites.length > 0`）；在页面/图片片段上自动剥离冗余 `volume` 并告警。
- **`src/project-copy.mjs` + `src/project-grant.mjs` + `src/mcp-project.mjs` + `src/mcp-local.mjs` + `src/auto-apply.mjs`**：
  - `inputs.json` 新增不可变 `baseline` 清单，`projectBinding()` 锚定 `baseline` 使副本新增/修改代码页面或桌面版改字幕后不会破坏已保存的 `OpenFilmCut` 持续授权（`grants.db` / `last.json`）。
  - `applyCodeWrites()` 采用匹配 OpenFilm `watch.mjs` `WRITING` 规则的原子 `.tmp` 重命名落盘，桌面版在 ~120ms 内热刷新预览；支持多步失败回滚、`undoLast()` 连同代码文件一并回退，以及拦截覆盖用户手动改过的代码页。
  - `get_project_summary` 与 `get_timeline` 自动附带 `codeFiles`（最多 64 KiB 源码回显），保持原有 4 个 MCP 工具名不变，无需在 Gemini Developer Mode 重新 `Sync schema`；单代码文件上限 `128 KiB`，保持 `mcp-local.mjs` 既有 `256 KiB` 请求体防滥用上限不变。
- **工作台去剪辑化（`src/project-assistant.js` + `src/city-cut.html`）**：
  - 常规工程模式下工作台仅保留工程选择、Gemini 连接、状态回执、「在 OpenFilm 桌面版查看」与切换项目，移除网页端审核编辑器与撤销按钮。

### P0.6 OpenFilm 内置免费 CC0 音效与配乐库（`op: "sfx"` & `op: "library"`）
- **`src/library-audio.mjs`（新建）+ `plugin/web-ai-bridge/core/capabilities.mjs` + `src/project-copy.mjs` + `src/mcp-project.mjs` + `src/auto-apply.mjs` + `src/editor-review.mjs`**：
  - 直接复用 OpenFilm 0.5.8 原生 `studio/server/library.mjs`（`libraryIndex`、`resolveLibraryId`、`fetchLibrary`、`refreshCommunity`）与 `src/library-search.mjs`（`findInLibrary` 中英文 + 标签 + 时长 + BPM/能量检索），在不新增第 5 个 MCP 工具名（免 `Sync schema`）的前提下，向网页版 Gemini 开放 **5,792 种 CC0 音效（`sound/*`）+ 1,239 首 CC0 配乐（`music/*`）**。
  - `get_project_summary` 中的 `capabilities.audioLibrary` 暴露实时目录数量、18 项常用精选音效 ID（`sfxPresets`）与 8 项精选配乐 ID（`musicPresets`）；网页版 Gemini 也可在 `validate_plan` 中提交纯 `{ op: "library", id, kind: "sfx" | "music", query, sec? }` 检索全库（`libraryMatches` 返回最优项及最多 8 个备选 `cid` 与精确 `dur`，不改时间线）。
  - 支持一步放置音效 `{ op: "sfx", id, cid? | query?, at, duration?, volume?, fade?, volumeKeys?, speed?, track | newTrack }`、`library` 别名配合 `insert`，或在 `insert.clip.src` 直接传 `sound/...` / `music/...`；`submit_plan` 通过 `fetchLibrary` 校验 SHA-256 后按桌面版 `saved.mjs` 同款路径原子导入副本 `assets/community-*`，锚定 `pinnedBaseline` 保持 30 天 OAuth `projectBinding` 不失效，并在 `undoLast()` 时自动清理新导入的内置音频文件。

## 2. 本机 OpenFilm 0.5.8 源码核实索引（只读路径）

安装根路径：`C:\Program Files\OpenFilm\resources\app.asar.unpacked\node_modules\openfilm`

| 能力 | 原生文件/接口 | 核实要点 |
| --- | --- | --- |
| 打开/切换工程并唤起窗口 | `studio/server/server.mjs` (`POST /api/open`) | `app: true` 时传 `now: true` 触发 `focusWindow()` 不弹外部浏览器；已打开标签不重复新开；返回 `{ project, url, pages }`（`pages` 为当前可见页面数） |
| 写入时间线 | `plugins/film/server.mjs` (`POST /api/plugins/film/projects/:id/edit`) | `agentKey` 放行且不查 Origin；调用 `editProjectFilm`，旧 `base` 无冲突时会合并并返回 `rebased: true`；WebSocket `followed` 事件 ≤1s 原地热刷新 |
| 版本历史保存 | `studio/server/server.mjs` (`POST /api/projects/:id/history/save`) | 请求体 `{ message }`；无 `expectedRev` 参数，会先结算再保存当前内容 |
| 原生抽帧/接触表/异常检测 | `plugins/film/lib/look.mjs` & `plugins/film/plugin.json` (`film_look`) | 已内置指定时间/区间接触表、全片黑屏/白闪/静帧/异常帧检测（`full: true`） |
| 原生响度归一化 | `plugins/film/lib/loudness.mjs` | 已内置全片 LUFS / True Peak 测算与自动音量调整 |
| 原生变换与特效关键帧 | `plugins/film/lib/clip-motion.mjs` | 已内置 `translate`/`scale`/`rotate`/`opacity` + `EFFECTS` + `EASES` |
| 原生转场定义 | `plugins/film/src/lib/transitions.ts`、`clip-presets.ts` | 位于前端 `.ts` 源码（打包进 `studio/ui/dist`），服务端无独立 `.mjs` 导出；白闪页面路由 `POST /api/plugins/film/projects/:id/transition-pages` |
| 原生文字组件 | `library/text/text/files/text.html`、`saved.json`、`fonts/` | 离线组件 `saved/openfilm/text-text/text.html`，含 `SmileySans.woff2`、`ZCOOLKuaiLe.ttf`，依赖 `data-props` 自动维护 `--clip-length` |
| 原生内置音效与配乐库 | `studio/server/library.mjs`、`community-library.mjs`、`src/library-search.mjs` | 索引 5,792 种 `CC0-1.0` 音效（`sound/*`）与 1,239 首 `CC0-1.0` 配乐（`music/*`），`findInLibrary` 离线毫秒级中英文检索，`fetchLibrary` 自动缓存并校验 SHA-256 |
| 本地 stdio MCP | `src/mcp-server.mjs` | 仅本机 stdio（无公网 HTTPS/OAuth），暴露启用插件的 actions |
| 其他内置运行时 | `resources/runtime/ffmpeg/`、`models/vision/`、`src/local-asr.mjs`、`src/stabilize.mjs` | 随附 `ffmpeg.exe`/`ffprobe.exe`、`onnxruntime-web`、`@mediapipe/tasks-vision` |

## 3. 代码归属审计（原生复用 vs 镜像/自写）

- **直接调用 OpenFilm 原生代码/API**：`film.mjs`、`ops.mjs` (`applyOps`)、`files.mjs`、`project-settings.mjs`、`media-links.mjs`、桌面版 HTTP API、随附 `ffmpeg.exe`/`ffprobe.exe`、`library/text/text/files/` 资产。
- **目前为镜像或自写的 4 处**：
  1. `capabilities.mjs` / `compile.mjs` 中的转场 `@keyframes` 与展开逻辑、`WHITE_PAGE`（镜像自 OpenFilm 前端 `.ts` 源码，服务端无直接 `.mjs` 导出）。
  2. `capabilities.mjs` 的 `TEXT_DATA_PROPS`（拷贝自 `library/text/text/saved.json`）及 `fit`/`position` 坐标换算（输出仍为原生 `box`）。
  3. `src/city-draft.mjs` 的 6 格 `ffmpeg` 接触表滤镜（未调用 `plugins/film/lib/look.mjs`）。
  4. `src/mcp-project.mjs` 的 `durationReader`/`probeImageSize` 与 `plugin/web-ai-bridge/core/media.mjs` 的纯函数镜像（浏览器端插件沙箱不可导入服务端私有模块）。

## 4. 当前自动化测试状态（2026-12-22）

- `npm test`（含 `tests/v2-protocol.test.mjs`）：**54 / 54 通过**
- `npm run test:gemini`（含 `tests/auto-apply.test.mjs`、`tests/city-cut.test.mjs`、`tests/gemini-assistant.test.mjs` 等）：**34 / 34 通过**
- 隔离约定：全部自动化测试隔离在 `tests/.tmp`，未触碰日常 `~/.openfilm` 或运行中的 1.0 进程。
