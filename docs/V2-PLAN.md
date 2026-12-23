# OpenFilm AI 剪辑工作台 · 2.0 版本需求与路线图

> 接续自 1.0 真实工程验收（2026-12-22）：网页版 Gemini（Helium & Neon High）已通过 `OpenFilmCut` MCP 跑通真实城市混剪工程四步闭环（读取工程/预览 → 读取时间线 → 预检自纠 → 提交待审 → 本机应用并交接桌面版），持续授权已修复为 24 小时访问令牌 + 30 天刷新令牌轮换续期。

## 2.0 核心目标与能力边界

把 1.0 的「能连上、能硬切、需网页确认」升级为 **「看得见、剪得出、直出本机 OpenFilm 桌面版」** 的正式版 AI 剪辑体验。

> **核心边界原则（2026-12-22 确立）：工作台的能力边界 = OpenFilm 自身。**
> - **OpenFilm 已有能力**：直接复用，绝不重复造轮子。
> - **OpenFilm 已有但未开放给网页版 Gemini 的能力**：通过 MCP / 插件协议桥接暴露。
> - **OpenFilm 原生交由 AI 决策的能力（看画面选镜、节奏叙事、构图判断）**：沿用 OpenFilm 原生工作流，把接触表/元数据交给网页版 Gemini 决策。
> - **OpenFilm 没有解决的问题**：不做、不自研算法、不额外引入第三方重型模型。

---

## 分阶段需求清单

下一轮按 [MCP 剪辑方案](MCP-EDITING-PLAN.md) 推进。先用网页 Gemini 验证图像可见，再补齐选镜前看原片、提交前看成片两个步骤。Gemini 只需了解工具的输入、输出和权限。工作台可以组合已有 CLI、插件、原生模块和工程流程完成一次调用。

### P0（第一批 · 体验质变，已完成本机落地与自动化回归，待真实网页版 Gemini 验收）

1. **[已完成] 免网页确认 · 自动应用到副本并直推 OpenFilm 桌面版**
   - Gemini 调用 `submit_plan` 通过预检后，本机自动将方案写入隔离副本，并立即推送/刷新到本机 **OpenFilm 桌面版**（不破坏原工程，无需在浏览器网页工作台手动点确认和交接）。
   - 支持同一副本多轮自然语言连续修改，避免隔离 Studio 与桌面版同时写同一目录的并发冲突，保留原生撤销 / 版本历史与助手一键撤销。
   - 保留网页确认作为可选/兜底模式。

2. **[已完成] 协议扩展：原生转场（`transition`）、文字/快闪字幕（`text`）与画幅适配（`fit: "cover"`）**
   - 支持在切点或片段上声明转场（对齐 OpenFilm 0.5.8 原生能力，优先覆盖推进 `push`、缩放 `zoom`、闪白 `flash`、叠化 `dissolve`、滑动等及 `duration`）。
   - 支持文字轨与 `text` / 标题片段（文本内容、位置/锚点、字号/颜色/描边阴影、入场/出场动画预设），严格做好文本安全转义、禁止脚本注入。
   - 支持画幅适配快捷字段（如 `fit: "cover"` / `"contain"`），避免非标准分辨率（如 1906×1080 放到 1920×1080）出现黑边，并支持图片宽高自动探测。

3. **[已完成] 协议自省（`capabilities`）+ 字段级精准报错**
   - 在 `get_project_summary` 返回完整的 `capabilities`（当前 OpenFilm 版本支持的全部 `ops`、合法字段、可用转场枚举、文字动画预设），立刻释放编译器已内置但此前未暴露的 `fade: [in, out]`、`volumeKeys`、`reverse`、`box`、`style`。
   - `validate_plan` 校验失败时，在保持不泄露本机绝对路径与敏感信息的前提下，返回脱敏后的字段级精确错误路径与允许枚举（例如 `ops[2].clip.transition: 不支持的字段`），成功时额外返回 `durationBefore` / `durationAfter` / `timelineDelta` / `gaps` / `warningCodes`。

4. **[已完成本机修复，待真实网页验收] 真正让 AI「看得见」：修复预览图透传 + 升级雪碧图**
   - 1.0 同时返回带图的 `content` 和纯 JSON 的 `structuredContent`。网页 Gemini 曾只报告时间戳，客户端是否忽略了图片块仍需实测。
   - 修复：带图响应去掉 `structuredContent` 冲突，将每段视频预览升级为带 `drawtext` 秒数标注、带体积压缩预算的 6 格（3×2）接触表雪碧图（contact sheet）；待在真实网页版 Gemini 中实测验证模型能否准确描述画面内容。

---

### P1（拟新增两个 MCP 工具）

5. **选镜时调用 `get_frames`**
   - 在已授权的素材中按源时间密集取帧，返回带素材 ID 和时间的拼图。由 Gemini 确认入出点、地标和尾板。
6. **预检后调用 `preview_plan`**
   - 用独立临时预览目录和 OpenFilm 原生渲染能力，按成片时间返回合成帧。保护当前副本、待审方案和撤销记录。提交前核对版本及方案一致性。

### 后续按需接入

7. **桥接 OpenFilm 原生变换与特效关键帧（`plugins/film/lib/clip-motion.mjs`）**
   - 直接复用 `clip-motion.mjs`，在白名单内开放 `translate` / `scale` / `rotate` / `opacity` 起止插值与缓动（`ease-in-out` / `ease-out`），支持推进缩放、快闪冲击与淡出黑屏。
8. **按需桥接 OpenFilm 原生字幕 / 防抖等已有能力**
   - 仅桥接 OpenFilm 0.5.8 已内置的 `local-asr.mjs`（本地字幕）、`stabilize.mjs`（防抖）等原生能力，不新增 OpenFilm 之外的算法或模型。
9. **复用原生响度测量和成片体检**
   - OpenFilm 可测 LUFS 和真峰值，并按目标调整整体响度。人声与配乐的相对音量由剪辑方案控制。全片黑屏、白闪、静帧和异常跳帧检查单独走 `film look --full`。

---

### 明确不做（超出 OpenFilm 能力边界）

- 不自研或引入第三方音乐副歌/Drop 段落识别、独立节拍检测算法。
- 不自研画面美学构图评分、运镜分类器或独立音轨干湿分离模型（如 Demucs）。
- 选镜、构图、空镜与叙事节奏判断统一遵循 OpenFilm 原生方式，由 Gemini 看接触表完成。

---

## 工程约束与既有边界

- 原工程文件默认保持只读不破坏；工作台与日常 OpenFilm 的隔离边界不变。
- 不要记录用户素材路径、凭据、令牌或授权链接到仓库。
- 持续连接访问令牌保持 `86400` 秒（24 小时）+ `RefreshToken` / `Grant` 30 天轮换续期（勿将单次 `AccessToken` 设超 24.85 天导致 32 位毫秒溢出）。
- 当前工作台运行中的 1.0 进程（若有）在 2.0 未就绪前不要随意中止；2.0 自动化测试需使用隔离的 `tests/.tmp` 与临时 `LOCALAPPDATA`。

---

## 底层调研结论（OpenFilm 0.5.8 源码核实）

### A. 原生转场与文字字幕设计（Neon 调研已完成）

1. **原生转场机制（`plugins/film/src/lib/transitions.ts` & `clip-presets.ts` & `ops.mjs`）**
   - OpenFilm 0.5.8 无原生 `{ op: 'transition' }`，所有内置转场由 `ops.mjs` 原语（`keyframes`、`props`、`split`、`move`、`insert`）组合实现，且 `restore.mjs` 已支持撤销 `film.keyframes`。
   - **非重叠镜头动效转场（`cut-*`，不移位、不影响节拍对齐）**：`cut-blur`、`cut-zoom-through`、`cut-pull-back`、`cut-flash-zoom`、`cut-whip-left/right/up/down`、`cut-shake`、`cut-spin` / `cut-spin-back`（通过 `@keyframes` + `calc(var(--clip-length) - <d>s)` 实现）。
   - **黑/白闪切（`dip-black`、`dip-white`）**：用 `fade` + 底层 `transitions/white.html` 实现，不改变片段时长。
   - **重叠转场（`dissolve`、`crossfade`、`move-*`）**：支持 `move-push-left/right/up/down`（推进）、`move-slide-*`、`move-wipe-*`、`move-zoom-in/out`、`move-blur-dissolve`、`move-flash-dissolve`、`move-iris`、`move-split-open`、`move-flip`、`move-squeeze` 等；通过 `head` 片段置于上轨 + `data-link` 绑定被 OpenFilm 桌面版 `findTransitions()`/`foldHeads()` 原生识别为可编辑转场图标。若入点有余量（handle），可无波纹保留后续节拍；否则标准 split + ripple。
   - **桥接协议设计**：在 `openfilm_plan: 1` 新增白名单 `{ op: "transition", from, to, type, duration, ripple? }`（保持禁止裸写 `keyframes`/`fields`）。

2. **原生文字/快闪标题机制（`library/text/text/files/text.html`）**
   - OpenFilm 禁止在 `film.html` 写内联文本，文字由离线内置组件 `saved/openfilm/text-text/text.html`（含内置中文字体 `SmileySans.woff2`、`ZCOOLKuaiLe.ttf`）以 `<iframe>` 片段挂载，桌面版 Text Inspector 原生识别（`isLibraryText`）。
   - 内置 15 种入场动画（`--in`: `none/fade/rise/drop/pop/zoom/blur/slide-left/slide-right/wipe/type/stamp/spin-in/flip-in/bounce-in`）、8 种循环动画（`--loop`）、8 种出场动画（`--out`: `fade-out/sink/lift/shrink/blur-out/wipe-out/zoom-out`），配合 `data-props` 自动维护 `--clip-length`。
   - 渲染侧 `overrides.mjs` 仅用 `createTextNode`/`<br>`，天然防 XSS；编译器仍需对颜色/字体/阴影/CSS 变量做严格正则白名单校验。
   - **关键工程踩坑**：`src/project-copy.mjs` 的 `verifyInputs()` 会拒绝副本中新出现的额外文件，因此需在 `prepareProjectCopy()` 预置 `saved/openfilm/text-text/*` 与 `transitions/white.html` 并写入 `inputs.json` 哈希；常规剪贴板/非隔离模式则由 `ui.js` 按需调 `project(id).takeSaved('openfilm/text/text')`。
   - **桥接协议设计**：在 `openfilm_plan: 1` 新增 `{ op: "text", id, text, at, duration, newTrack/track, position/box, font, size, weight, color, stroke, strokeColor, shadow, background, align, letterSpacing, in, inDuration, loop, out, outDuration, fade }`（默认放 `newTrack: 0` 顶层轨，支持 `position: center/top/bottom/lower-third` 自动按舞台尺寸计算 `box` 和 `size`）。

### B. 免网页确认自动应用并直推 OpenFilm 桌面版（Carbon 源码核实已完成）

1. **单文件夹单 Studio 独占（核心避坑）**
   - 严禁让工作台隔离 Studio 与 OpenFilm 桌面版 Studio 同时管理同一个副本目录：OpenFilm 的 `person-edits.mjs` 会在用户于桌面版微调后按「用户优先」策略静默覆写回滚外部 Studio 的第 2 轮写入。
   - **正确架构**：`autoDesktop: true` 时**不启动工作台隔离 Studio**，直接通过本机 OpenFilm 桌面版 Studio（`app: true`）`~/.openfilm/run.json` 中的 `agentKey` 独占管理该副本（已核实 `agentKey` 对 `POST /api/projects`、`GET /api/projects/:id`、`POST /api/plugins/film/projects/:id/edit`、`POST /api/projects/:id/history/save`、`POST /api/open` 全部放行且不查 Origin）。无桌面版或手动待审兜底模式再沿用隔离 Studio。

2. **原地热刷新 + 窗口唤起**
   - 通过桌面版自身 `/api/plugins/film/projects/:id/edit` 写入后，已打开标签页经 WebSocket `followed` 事件 ≤1 秒原地热刷新；第 2 轮调用 `/api/open` 只激活已有标签页、不重复开新标签。
   - 对 `app: true` 的桌面版传 `now: true` 会触发 `focusWindow()` 唤醒最小化/托盘窗口且不弹外部浏览器；冷启动 `pages === 0` 时以 400ms 间隔短重试最多 4 次。

3. **混合多轮（人在桌面版改 + Gemini 接着改）**
   - 每轮读取前先向桌面版 `GET /api/projects/:id` 结算，再用 `acceptDesktopChanges()` 同步合法修改过的 `film.html` / `captions.vtt` / `.openfilm/settings.json` / `.openfilm/subtitles.json` 哈希到 `inputs.json`（素材目录与防链接校验不变）。
   - 提交前严格核对 `before.rev === plan.rev`，不一致返回 `stale` 拒写，禁止静默 rebase。

4. **版本历史与一键撤销**
   - 首轮写入前调用 `POST /api/projects/:id/history/save` 保存「初始版本（原工程副本）」；检测到用户手动修改时保存「AI 修改前手动调整」；AI 写入后在串行锁内异步保存「`Gemini: <摘要>`」（避免大素材首次进入 `.openfilm/history/media` 阻塞 MCP 响应）。
   - 助手页同时保留「撤销上次 AI 修改」按钮（调桌面版 `/edit` 执行 `restoreOps` + `undo: true`），与桌面版原生撤销/版本历史互补。

5. **超时与兼容性边界**
   - `src/mcp-oidc.mjs` 回环网关超时放宽至 `30s`、`src/mcp-local.mjs` `requestTimeout` 放宽至 `35s`（覆盖桌面版冷启动 20s 窗口）。
   - `autoDesktop` 模式下单次连接收到提交后不自动断开隧道以支持多轮连续修改；保持 `projectBinding()` 哈希公式不变，不破坏已有 `OpenFilmCut` 授权。
   - 切勿在 `src/mcp-oidc-cli.mjs` 顶层新增 `./studio.mjs` 中除 `inspectStudio` 之外的导入，避免破坏 `tests/remember-local-worker.mjs` 测试钩子。


