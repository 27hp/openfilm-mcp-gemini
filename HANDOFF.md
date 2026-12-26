# HANDOFF — OpenFilm AI 剪辑工作台

## 当前交接 · 2026-12-26 · `v0.4.0` 接力进度快照

- **当前 Git 基线**：`main` 在 `ff235e3` 基础上完成本轮「顶栏联系作者 GitHub 弹窗 + `? 帮助`/README 联系入口 + 剪辑跑通单次 GitHub Star 弱弹窗」收口提交（`https://github.com/27hp/openfilm-mcp-gemini`）。
- **已完成交付**：
  - `990570a`：原地直连剪辑（`src/in-place-session.mjs`）、放行 NTFS 硬链接、单 Studio 绑定、MCP 单次摘要内联 `tracks`、`submit_plan` 直返最新 `rev`、新增 `get_visual_preview` 原生看图；
  - `aa893a2`：零依赖五语种 `src/i18n/`、`WorkbenchError` 结构化错误码与 `tests/i18n.test.mjs`；
  - `957f13c`：深浅双主题桌面伴侣 UI（严格 CSP 零内联 `style=` + `? Help` 侧滑双语 SVG 抽屉）、纯 ASCII 启动器 `OpenFilmCut.cmd/.command`、中英双语文档门面并升级版本至 `0.4.0`；
  - `c0289a1`：旧版 `review-*` 30 天 OAuth 授权自动迁入 `global-v1` + 确定性 DCR 客户端兜底 + 令牌失效重连入口修复；
  - `ba9d728`：`lazyDesktop` 零阻塞秒开工程 + `ngrok`/preflight 并行 + 自动续连与 `Sync schema` 直达入口；
  - `88298b3`：DCR 多回调自动注册 `201` 修复（上限放宽至 16）、13 项新用户真机实测体验与容错打磨、居中单栏线性极简工作台重构及 `.gitignore` 屏蔽 `docs/tutorial-assets/`；
  - `ff235e3`：工作台 6 处分页内嵌图文教程 + 灯箱放大预览、9 张脱敏 WebP 步骤截图同源只读路由（`/guide/*.webp`）及中英双语 `QUICKSTART` / `README` 图文复用；
  - **本轮收口提交（联系作者 GitHub 弹窗 + 多入口开源反馈 + 剪辑跑通单次 Star 弱提示）**：
    - 顶栏新增洋红细描边「联系作者」（`#contactBtn`）按钮与居中极简 GitHub 弹窗（`#contactModal`，含开源仓库 `github.com/27hp/openfilm-mcp-gemini`、问题反馈 `Issues`、作者主页 `@27hp` 三条直达入口，支持遮罩/`Esc`/关闭按钮与焦点回落，覆盖工程选择页 `city-cut` 与工程工作台 `project-assistant`）；
    - `? 帮助` 侧滑抽屉底部新增开源与反馈快捷栏，中英文 `README.md` / `README.zh-CN.md` 同步补充联系作者与仓库/Issues/`@27hp` 章节，双语 `en` / `zh-CN` 词条对齐且严格 CSP 零内联 `style=`；
    - 工程工作台在成功跑通剪辑（`autoApply.appliedCount > 0`）后延迟约 800ms 于右下角柔和浮现单次 GitHub Star 弱弹窗（`#starToast`），点击操作或「不再提示」立即隐藏并持久化记录 `localStorage['openfilm.starPrompt.dismissed'] = '1'`，永不重复打扰；通过 Playwright 1280×820 浅色真实渲染验收（0 console error、0 pageerror、无横向溢出）。
- **下一步候选**：
  1. 可选升版打 tag（如 `v0.4.0` / `v0.4.1`）并执行 `npm run package` 产出发行压缩包；
  2. 按需推进 `docs/V2-PLAN.md` 后续可选音频鼓点/高潮或镜头运动增强能力；
  3. 所有后续开发继续严格遵循用户 5 条总指挥运作铁律（主对话纯指挥、Antigravity 按需分档派单、务实止损、只用成熟轮子、子代理最小喂料一事一弃）。

## 历史交接 · 2026-12-22 北京时间

**核心目标** 用户在网页版 Gemini 提出剪辑要求，Gemini 经 OpenFilmCut MCP 读工程、读时间线、预检并提交，用户在本机确认后才应用到隔离副本。不要代剪、复制 JSON 或补交。此前的测试与工程时限以本节为准。

**真实工程验收准备** 已使用本机城市混剪样本工程完成验证。原工程只有素材，三个视频文件名均含 #。已修复原生素材清单过滤这类文件的问题。三段视频约 35.367、17.933、17.933 秒，均有音轨，目标 1920 × 1080。已校验隔离副本和源素材逐一相同，本机可生成三张三帧拼图。仅在用户允许预览时随授权摘要发送。准备过程中已关闭第一份空时间线副本的 Studio，第二份副本用于联调。当前 Windows 用户已在本机加密配置 ngrok，工程回调缓存仍需核对。已有 OpenFilmCut 优先使用其准确回调，请勿复用测试权限、令牌或历史编号。不要记录用户素材路径、凭据或授权链接到仓库。

**自然语言剪辑** 北京工程的最新要求是 12 秒，但工程模式没有固定时长、画幅或轨数限制，支持自然语言多轮修改，实际剪法以用户在网页版 Gemini 对话中的最新要求为准。工程助手不再传递或恢复固定的 10 秒预检，旧授权记录中的 mix 也不再生效；固定时长仅供独立回归测试使用。已用模拟客户端在隔离工程验证 12 秒单轨、3.5 秒竖屏静音改稿及 10 秒双轨等预检和提交待审。真实网页首次尝试返回 401，助手为 awaiting_redirect；已有 OpenFilmCut 重新关联时若本机未缓存回调，`/auth` 会返回 409 并仅展示规范 Google 回调供手动复制（不回显 state/PKCE、不自动登记或授权），需手动粘贴到本机助手第一步提交，刷新授权页后再在本机核对确认。Use now 不能证明当前副本已授权。

**单次连接** 最长 2 小时，临时访问令牌和刷新均受剩余窗口限制。授权页核对编号仍为 2 分钟。单次连接收到待审即开始断开公网，本机待审另保留最多 2 小时。临近到期或隧道退出时保留已排队的方案。已丢弃或结束待审可在副本未变时重新连接，需重新授权和预检。

**持续工程模式** 连接助手现在提供「记住本工程授权」。首次授权成功后，授权按工作台、单个副本、工程身份、素材清单及预览权限绑定，持久化授权由 Windows DPAPI 和本机加密存储保护。关闭入口后，重新运行「用 Gemini 剪辑工程.cmd」会显示「继续上次剪辑」，恢复同一副本并自动连接。方案每轮仍进入本机编辑器待审，只有用户确认才写入；持续模式下同版本新提交经预检后会替换未确认待审（返回 replacedPending），旧弹窗确认返回 409 且不写入工程，需核对新弹窗后再确认或丢弃。应用确认后会更新副本清单中的 film.html 哈希，下一轮读取新 revision。用户可以在助手中「忘记此工程授权」。真实 Gemini 的跨进程长期恢复尚待本次账号验收，自动化已覆盖令牌刷新、授权绑定、待审替换、断线和新版本读取。

**验证** npm test 43/43 和 npm run test:gemini 30/30 通过。`tests/city-cut.test.mjs` 以真实隔离 OpenFilm 配合模拟 Google 客户端，覆盖带 # 的中文文件名、竖屏预览、助手授权选择、重新关联 409 手动回调提示与异常参数过滤、无固定时长/轨数的自然语言多轮改稿、持续模式新提交替换待审且旧确认不生效、格式纠错、模拟第 119 分钟原令牌读取和刷新、提交后立即模拟断线、编辑器确认及时间线重读。真实网页版 Gemini 验收仍待完成，仍需核对真实授权、四项工具成功回执、多轮修改、预览识别及本机待审，未获用户确认不能应用。当前工作树未提交，不要重置或覆盖其他改动。

**2.0 P0 阶段落地与红队收口（2026-12-22）**（客观事实与 OpenFilm 0.5.8 源码索引见 `docs/V2-FACTS-INDEX.md`）
- **P0.1 免网页确认自动应用并直推 OpenFilm 桌面版**：新增 `src/auto-apply.mjs`，采用单文件夹单 Studio 独占策略（通过桌面版 `agentKey` 独占调 `/api/open`、`GET /api/projects/:id`、`/api/plugins/film/projects/:id/edit`、`/api/projects/:id/history/save`，无桌面版时降级至隔离 Studio）；`src/project-copy.mjs` 预置 `saved/openfilm/text-text/*` 与 `transitions/white.html` 并提供 `acceptDesktopChanges()` 支持用户在桌面版手调/Ctrl+Z 后 AI 续剪；助手前端新增免网页确认开关（默认勾选）、「在 OpenFilm 桌面版查看」与「撤销上次 AI 修改」按钮（保留网页确认作为兜底）；网关与 MCP 超时放宽至 30s/35s。
- **P0.2 原生转场、内置文字与画幅适配**：新增 `plugin/web-ai-bridge/core/capabilities.mjs`，扩展 `compile.mjs`、`context.mjs`、`spec.mjs`、`ui.js`，支持 OpenFilm 0.5.8 原生 `transition`（`cut-*`、`dip-black`/`dip-white`、`dissolve`/`crossfade`/`move-*` 含链式与 `ripple: false`）、`text`（内置 `text.html` + `data-props` + `--clip-length` + 15/8/8 种动画预设与严格白名单防注入）、`fit: "cover"|"contain"`（含纯 JS 图片宽高探测）及 `volumeKeys`。
- **P0.3 能力自省与脱敏字段级报错**：`get_project_summary` 返回完整 `capabilities`；`validate_plan` 结合 `errorDetails` 返回脱敏后的 `ops[i]...` 精确路径与允许枚举，并新增 `durationBefore`/`durationAfter`/`timelineDelta`/`gaps`/`warningCodes`。
- **P0.4 预览图透传修复与 6 格标秒雪碧图**：`src/mcp-local.mjs` 带图返回时去掉 `structuredContent` 冲突；`src/city-draft.mjs` 升级为 3×2 6 格 `drawtext` 标秒接触表并带 72 KiB 自适应压缩预算。
- **红队审计与回归验证**：结合红队审查修复了并发 `rebased` 撤销保护、缺失内置资源预检拦截、`ripple: false` 余量不足防空洞、`speed: 0.1` 低速取整、64 字符衍生 ID 截断、删空轨白闪层级、隐藏/静音轨转场规避及 `transitions/` 内部目录资产过滤等问题。`npm test` **54/54** 与 `npm run test:gemini` 全部 34 项（含 `auto-apply.test.mjs`、`city-cut.test.mjs`、`gemini-assistant.test.mjs` 等）通过；下一步进入真实 Chrome 网页版 Gemini 视觉与桌面直推真人验收及 P1 音频/视频分析接入。

**令牌修复与 1.0 真实验收通过（2026-12-22）**
- 持续工程模式单次访问令牌改为 24 小时（`86400` 秒，避免 30 天 `2592000` 秒换算毫秒超出 32 位有符号整数上限导致 Google 客户端拒收/丢弃令牌），同时保留 `RefreshToken` 和 `Grant` 为 30 天并支持轮换续期，会话连接没有两小时自动关闭。未勾选「记住本工程授权」时仍为单次连接，最长 2 小时。本机工程助手新增「工具同步」显式状态，授权后未收到带令牌的 `tools/list` 时显示「待同步」并提示到 Developer Mode 执行 `Sync schema`。
- **真实工程 MCP 闭环验收通过**：Chrome 网页版 Gemini（实测 `Helium` 与 `Neon High` 均通过）停用第三方 `MCP SuperAssistant` 扩展并经 Developer Mode `Sync schema` 同步新版 4 项工具后，对城市混剪样本副本（`review-******`，3 段含 `#` 文件名视频）实际完成 `get_project_summary`、`get_timeline`、`validate_plan`（含自主纠错）和 `submit_plan` 四步闭环（`authenticatedRequest: 200`、`authenticatedList: true`），并在 2.0 模式下实测通过原生附件关键帧 + `op: "page"` 自定义代码动效 + `move-zoom-in` 推进转场自动直推本机 OpenFilm 桌面版。
- **2.0 规划已转交新对话**：详尽的 2.0 需求（免网页确认自动应用直推 OpenFilm 桌面版、原生转场与文字字幕协议、能力自省与字段级精准报错、修复预览图 `structuredContent` 透传冲突、音频鼓点/高潮分析、视频镜头/运动分析）见 `docs/V2-PLAN.md`。

## 历史交接 · 2026-12-21 21:53 北京时间

**核心目标第一条** 用户在网页版 Gemini 中发出剪辑要求，Gemini 通过 MCP 控制用户本机的 OpenFilm 完成剪辑。

**最新验收路径** 用户先在本机 OpenFilm 工程导入素材并保存，选择该工程建立独立剪辑副本。由会员 Chrome 里的网页版 Gemini 经已登记的 OpenFilmCut MCP 读取素材和时间线、预检、提交待审。用户在本机确认。北京示例用三段风景视频，10 秒高燃混剪，画幅跟随多数素材，原声独立成轨。用户明确拒绝复制 JSON、Codex 代剪和手动补交。需要配合时用弹窗一次讲清楚。

**本轮本机开发** 双击「用 Gemini 剪辑工程.cmd」打开本机选择页。src/city-cut.mjs 调用系统文件夹选择器，建立隔离副本，支持结束后再选工程。新入口只收 MCP 提交。src/city-draft.mjs 负责可选的三帧拼图和 10 秒混剪校验。对外统一使用四个工具及 openfilm_plan。勾选预览后，授权摘要可携带最多 6 张无声 JPEG 拼图。真实 Gemini 能否识别仍待验证。未选择真实工程前，保持公网关闭。

**验证边界** 本轮 npm test 43/43、npm run test:gemini 29/29 通过。后者含独立运行也通过的 tests/city-cut.test.mjs。该测试 使用三段合成视频、模拟 Google 客户端、实际 CLI、隔离 OpenFilm 和回环网关，验证断开重连、无声素材拒绝、画幅与两轨时长、重试去重、待审、确认应用及停止副本。真实北京仍缺用户指定的工程、授权后四项工具回执、画面识别核对和待审界面。未取得用户确认前禁止应用。前一版按附件顺序 A/B/C 绑定及提交时建工程的待办已由本节取代。

### 可靠结论

- **现在没有公网隧道**。已停止 65320 上旧的手动北京页，旧浏览器标签不代表服务在线。未为北京启动任何新公网连接。旧项目助手有几个本机进程，勿误用或关闭其他项目。此前授权只针对餐饮副本，不能移给北京。不要回传、记录或重放授权链接、编号、cookie、令牌、Studio key。
- 合成 TrailerVerify 曾通过真实 Gemini 完成四项 MCP 调用。另一真实样本工程在 21:26 左右通过工程 OAuth 和工具发现，摘要、时间线成功，预检前 15 分钟到期。用户随后给出 JSON，由本机预检及补交，用户在编辑器确认。21:53 本机状态为 offline=true、reviewStage=applied、phase=closed。原片 37 秒未变化，独立副本 `review-******` 已改为 37.5 秒。此事已结束，**不计为真实工程 MCP 四步闭环**。
- 固定地址使用 ngrok 和 /project/mcp，客户端 openfilm-project，scope 为 openfilm:project:review。用已有 OpenFilmCut，勿重建旧测试 TrailerCreative，勿让测试令牌访问真实项目。工程回调已独立缓存，令牌按会话失效。仅在用户选好素材和准备联调时开启。工程模式网页可选最长 2 小时，成功提交后断开公网，本机保留待审，仍由用户确认。此前 27 项 Gemini 测试及单独离线恢复测试通过，发生在北京重构之前。真实长时令牌续期尚未验证。

### 上轮开发记录（已由最新验收路径取代）

1. 主分支 main，HEAD d94e2e0，改动在同一 Windows 工作区，尚未提交。先看 git status，包括未跟踪的 src/city-cut.{mjs,js,html}、src/city-draft.mjs、tests/city-cut.test.mjs。不要重置、覆盖其他改动、上传素材或推送 GitHub。仅改工作台，未修改 OpenFilm 安装源码。
2. 北京 MCP 改造**未完成、未跑通**。最早手动版测试结果不可沿用。新设计沿用四个工具，无需重新注册第五个工具。src/city-cut.mjs 仅在本机按 A/B/C 绑定三段视频并进入项目助手，/prepare 不开公网。src/project-assistant.mjs 的 city 模式不接受 pastePlan。src/mcp-oidc-cli.mjs 的 --city 启动隔离 Studio。src/city-draft.mjs 为新建前的素材批次提供虚拟摘要与空时间线，用 validate_plan 预检并在 submit_plan 收到相同方案时才建独立工程、送编辑器待审。使用原声 sound:true，画面静音。设计要求本机预检与 MCP 校验用同一版本的操作。公网不能确认应用。
3. **先修已知测试断点**。tests/city-cut.test.mjs 仍从 city-cut.mjs 导入已移到 city-draft.mjs 的 cityPlan，并操作已移除的文本框。重写为绑定三段合成视频、通过真实 CLI 和模拟 OAuth 客户端发起 MCP 的集成测试。参考 tests/gemini-assistant.test.mjs existing 分支和 tests/remember-local-worker.mjs。测试时设 OPENFILM_CITY_NO_OPEN=1，禁止真实隧道。验证错误方案拒绝、重试、同一请求不重复建工程、有效提交前无工程、总时长和原声、待审确认及自动断开。单独运行 node --test tests/city-cut.test.mjs，再运行 npm run test:gemini。不要把本机测试算作真人验证。
4. 重点检查 src/mcp-local.mjs 的工具说明仍要求 openfilm_plan，而北京草稿使用 openfilm_new、project、rev、shots、audio。统一对模型的说明，避免错误的 schema。关注长视频全量反复哈希和网关 8 秒超时、建工程中途失败后的恢复、按源音轨实际可用性处理原声、Studio 生命周期和连接过期后的行为。最后几次改动只做了部分语法检查。不要提前声称北京可用。
5. 三个原片尚未绑定。用户只说会上传给 Gemini，当前 4 个工具没有接收 Gemini 附件字节的接口。优先让用户给一次文件路径或按上传顺序选择本地原片，后续全部让 Gemini 经 MCP 操作。不要扫描无关文件。等本机测试通过、素材已备妥，明确本次对外范围，再在已有连接器做真实验证。验收证据应包括真实四项工具回执、新建工程名、10 秒主时间线、独立原声音轨及待审界面。不要在用户确认前应用。

以下是历史记录，若有冲突以本节为准。

更新于 2026-12-21。工作台支持 OpenFilm 0.5.7、0.5.8 和 `openfilm_plan` 协议。剪辑页支持剪贴板剪辑和「交给桌面版」。普通启动默认关闭 MCP。

## 固定地址与自由剪辑进度

### 2026-12-21 · 工程方案断线恢复

- 真实 Gemini 已完成工程专用授权及四项工具发现，读取了工程摘要和时间线。原 15 分钟测试窗口到期，未收到远程预检和提交。用户提供的完整 JSON 已在本机通过预检并进入待审。此结果不计为远程提交成功。
- 工程助手新增本机粘贴入口。工程网页可显式选择最长 2 小时的连接或 15 分钟短测，收到有效方案后主动断开。访问令牌仍为短期，刷新仅限同次会话。旧测试模式时限不变。长窗口已在本机模拟授权与提交，真实 Gemini 跨 15 分钟续用仍需实测。

### 2026-12-21 · 真实工程的连接器登记

- 本机收到旧测试连接器重新关联的授权请求，返回 HTTP 400。请求仍指定 `openfilm:synthetic:review`，真实副本要求 `openfilm:project:review`。未发放工程令牌，未获得待审方案。不要重发旧链接或把测试权限映射到真实工程。
- 工程副本统一使用 `/project/mcp`、`openfilm-project` 和单次工程授权。首次登记建议命名 OpenFilmCut。默认及 `--existing` 只查工程专用回调，查不到即进入首次登记。`--fresh` 强制手动提交新回调。成功换取令牌后按域名和连接器类型分开缓存回调，工程授权本身不跨会话复用。原测试连接器保留自己的回调和权限。
- 本机可查看授权失败类型和各阶段 HTTP 状态。不要记录或传送带查询参数的授权 URL。本机模拟覆盖新登记、已有工程回调、缺少工程回调及错误测试权限。真实 Gemini 重新登记、授权和待审提交仍待验证。此前同域名的两个路径出现过重复登记提示，先检查 Gemini 上已有的连接器，勿自动删除。

- 专用入口「启动 Gemini 工作台.cmd」先启动独立 Studio，再打开本机助手。首次点「连接 Gemini」才启动 ngrok。固定地址可记住 Google 精确回调。选择记住授权并成功签发后，下次双击专用入口自动尝试续接。授权仅适用于同一公网来源、回调、客户端、待审权限和 TrailerVerify 自由剪辑副本。断开保留授权，忘记授权清除本机令牌和授权记录。停止工作台会触发断开，关闭网页标签不会。
- 访问令牌 10 分钟，授权最长 30 天。当前 Windows 用户通过 DPAPI 保护本地数据密钥，授权数据加密保存在用户目录。登录会话、一次性编号和授权码不跨进程保存。普通临时联调仍限 15 分钟。
- 固定地址在空白服务上两次启动一致。真实 oidc-provider 配合模拟客户端通过重启、刷新轮换、回调隔离、到期、撤销和遗忘测试。隔离 Chromium 和真实工作进程完成了本机 UI、工作台退出断开测试，替换了外部隧道。23 项 Gemini 回归、43 项基础测试、1 项启动测试通过。启动测试应独立运行，和其他 Studio 测试并行时可能因备用端口释放而改变所选端口。
- 自由剪辑场景不指定镜头、音量或预期答案，提交必须与最近成功预检的工程、版本和操作相符。助手显示创意及实际改动。已验证隔离编辑器应用与撤销，基准主时间线未变。可手动附加本机 data/exports/TrailerVerify-Original-8s.mp4 让 Gemini 看到带声音的预览。
- 2026-12-21 固定域名已通过真实 Gemini 首次授权。Gemini 授权后发现四个工具，助手确认带授权的工具列表读取成功，本机有可续用的授权记录。默认应用名与旧应用重名，使用 TrailerCreative。用户在 Chrome 发送 8 秒预览和自由剪辑要求后，工程摘要、时间线和方案预检三项实际调用均成功。仅凭授权记录不能判定重启复用成功，仍需重启后的真实调用验证。
- 首次连接若先点 Next、后提交回调，旧版会在 ngrok 提示页后遇到 404。补齐 Google 精确回调后可刷新原授权页。新启动的助手会在缺少回调时显示操作提示，不接受、回显或保存请求中的参数。该路径已在四种模式下回归通过。
- 2026-12-21 17:08（北京时间）真实 Gemini 自由剪辑已到本机待审，四项工具全部返回成功。网页出现了 submit_plan 权限弹窗，用户另发过一次原样提交的指令，本次不计为全程无人干预。读取待审队列核实 8 秒、8 轨、修改 12 段、无新增删除、无预检警告。方案将开场设为 2 倍速，3 秒处助跑加速至 2.5 倍，3.5 秒同步音效并转 0.75 倍慢动作。待审时副本和基准主时间线哈希相同。预检不评价画面和混音质量。

### 2026-12-21 · 真实方案应用、导出和重启

17:34 收到应用回执。基准 15 个输入哈希全部未变。剪辑副本改变了主时间线和自动字幕。12 个片段变化，主画面轨连续覆盖 0 至 8 秒。口播和 10 处字幕时间戳均后移 50 毫秒，文本不变。

原片和 Gemini 版在 6 至 7.5 秒仅显示黑底贴纸。OpenFilm 0.5.8 嵌套时间线的默认黑底遮住了主画面。仅在另存的副本中将 SubClip 的 html、body 背景设为透明，重新原生导出，动作恢复。解码音频与 Gemini 版逐样本相同。其他工程可能有意使用不透明背景，未全局修改。结构预检无法判断实际遮挡，后续也应抽查导出。

本地 data/exports 下原片、Gemini 版、透明修正版和三栏对比均为 8 秒、240 帧，完整音视频解码通过。对比使用 Gemini 音轨。工程和视频不进代码包。

实际重启 ngrok 和 OAuth 进程后，固定 URL 与回调均复用成功。发现接口 200，匿名读时间线 401，控制、待审、编辑器、内省与文件路径均 404。已断开，外部发现接口复查 404。授权保留，尚未由真实 Gemini 在重启后再调用。固定入口目前只绑定 TrailerVerify。接入真实项目需另行选择并授权隔离副本，不得扩大原测试授权。

## 已实施

- 启动器拒绝从目录联接或符号链接落地状态。`start --project` 和 `open <folder>` 只接受工作台 `Projects` 内的现有路径。Studio 识别同时检查已广告的回环地址、`home` 和桌面身份。停止使用原生 `/api/quit` 的 `whenIdle`，Studio 正在处理任务或拒绝退出时保留进程。
- 桌面交接脚本现在只向刚核验的日常 `app:true` Studio 发送原生 `/api/open`。先匹配日常 home，再使用那份 `run.json` 的凭据。工程仍按原文件夹打开。用户已通过桌面版菜单验证同一工程可打开。勿在两个环境同时编辑同一个文件夹。
- 剪贴板写入前重新核对当前工程。撤销核对用户看到的版本和撤销记录。多步写入中途失败时，发现有并发编辑就保留当前版本，提示使用版本历史。
- 范围限工作台源文件和独立合成夹具。现有 `data/` 里的插件在用户下次正常重启工作台时同步。

## GemLatch 与 Gemini

- [GemLatch 仓库](https://github.com/DicSeek/gemlatch/tree/c5b9827ba4a62d556cce5c0d4b0b5d7323cccef1) 经 GitHub API 核实，所读 `main` 提交为 `c5b9827ba4a62d556cce5c0d4b0b5d7323cccef1`。[LICENSE](https://github.com/DicSeek/gemlatch/blob/c5b9827ba4a62d556cce5c0d4b0b5d7323cccef1/LICENSE) 是 GPL v3，工作台使用 MIT。GemLatch 的网页接入方式是通过公网 HTTPS 暴露 Streamable HTTP MCP 给 Gemini Developer Mode。可复用公开协议和架构思路。原型独立实现，未引入 GemLatch 代码或二进制。
- 用户确认将首选语言改为 English (United States) 后，Gemini Developer Mode 和「Connect to an MCP server」弹窗已出现，后续实测结果见文末。Google 的自定义 MCP 联调用公网可达的 HTTPS 和 Streamable HTTP，支持 POST 返回 JSON，GET 不提供事件流时可返回 405。[Google Developer Mode 接入步骤](https://developers.google.com/connected-apps/mcp/dev-mode/usage) · [Google MCP 接入标准](https://developers.google.com/connected-apps/mcp/server-optimization) · [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## 第二阶段本机服务

对已启动的隔离测试 Studio，执行 `node src/mcp-local.mjs --project "<独立测试数据目录>\Projects\<合成工程>"`。数据目录必须位于本工作台的 `tests\.tmp`。默认只读，服务仅监听 `127.0.0.1`，终端显示 MCP 地址。附加 `--review` 才会开通待审队列，并打印另一个回环端口上的本机确认页。按 Ctrl+C 停掉这一个进程和两个监听。待审记录保存在进程内。运行 `node --test tests/mcp-local.test.mjs` 会自动创建合成工程、启动隔离 Studio 并复现验证。

| 工具 | 结果 |
|---|---|
| `get_project_summary` | 工程身份、原生 revision、尺寸、时长估算和素材条目 |
| `get_timeline` | 主时间线、轨道和片段，以当前磁盘版本为准 |
| `validate_plan` | 输入 `openfilm_plan: 1` 的 JSON 文本，核对 `project` 和 `rev`，复用插件编译器与原生 `applyOps` 试运行，返回统计或校验结果 |
| `submit_plan` | 仅在 `--review` 时出现。通过同样的预检后登记一份待审方案。返回指纹与状态，工程内容保持原样 |

绑定依据是启动参数指定的测试工程目录、`.openfilm/id`、隔离 Studio 的 home、进程及运行凭据。工具参数和剪辑标签页都无法切换绑定。工程身份变化或 Studio 重启后需要重新绑定。工具读取已保存的主时间线和项目内素材清单。返回项目相对素材路径，省略片段自由文本名称，可识别的素材越界错误会返回合规片段 ID、时间字段、请求值和源时长，其余错误仅返回校验类别或操作序号。工作台使用本机 ffprobe 探测受支持的音视频时长，探测失败时保持未知。

### 方案确认、应用与撤销

- 本机待审页展示工程、版本、增删改、轨道变化和编译后的操作明细。点击确认后消费一次性票据，重新读取绑定工程，核对身份、版本、SHA-256 方案指纹以及原生操作批次。重复提交合并为同一条待审记录，重复确认和过期确认会被拒绝。该确认页使用独立回环端口，MCP 地址仅提供工具调用。
- 确认后可把方案复制到工作台的「应用 AI 剪辑方案」，由用户触发现有原生编辑和「撤销本次修改」。MCP 和确认页本身均不写工程。实测 0.5.7 的原生 `/edit` 接受旧 `base` 的不相关修改并报告 `rebased: true`。直接写入仍需 Studio 端提供严格基准版本检查，并对多批应用与撤销提供可验证的原子边界，当前保持手动交接。

## 第三阶段 OAuth 联调

已获准临时开放一个绑定合成工程的专用只读端点。无既有公网主机或外部 OAuth 配置时，也可使用下方已本机验证的自托管方案。

- 2026-12-19 的公网窗口于 17:53:06 UTC 到期（北京时间 12 月 20 日 01:53:06）。开放期间匿名 MCP 返回 401 和 OAuth challenge，资源发现返回 200，Studio、待审、内省、工程文件均返回 404。到期后原发现地址返回 HTTP 530，临时隧道、网关和测试 Studio 均已退出，旧诊断状态文件仍显示 `oauth_ready`。本轮保留该文件作为故障记录。
- Gemini 已进入等待确认页。现场记录显示终端收到两次粘贴尝试，未见成功提交，随后出现新编号和浏览器 403。没有真实令牌签发或 Gemini 工具调用的证据。回环测试证实旧代码在同一授权页提交后再次加载时会分配新编号。回环也证实缺少会话 Cookie 时会返回 403。现场 403 的具体原因未确认，请求会话丢失、失效或不匹配均可能触发该响应。
- 修复后等待页保留一个编号，由操作者在本机输入一次 `approve <编号>`。终端确认后回到原页点「检查确认结果」。重复页面请求、重复命令或错号都不产生第二次授权。过期或失去会话时，页面会提示从 Gemini 重新发起连接；输入途中到达的终端通知延到本次输入完成后显示。关闭会先记录 `closing`，清理后记录 `closed`、原因和时间，清理异常记录 `cleanup_failed`。
- 本地回归通过已提交页面重访、错号、重复命令、缺 Cookie、过期后重试、输入行通知隔离，以及实际 CLI 正常退出与缩短测试时钟后的自动关闭。两种退出都验证状态落盘和网关不可连接。此轮始终使用回环合成工程，未重启公网隧道，等待用户明确准备好再开下一轮。
- `--fixture` 自建合成剪辑并管理隔离 Studio。Quick Tunnel 可先开放返回 401 的 MCP 和资源发现路由，供 Gemini 为临时主机名生成回调。用户在本机录入精确回调后才开启授权、令牌等路径。前后两阶段共用原 15 分钟期限，输入 `quit` 可提前关闭。
- 经用户确认准备好后启动了修复后的新窗口，截止 2026-12-19 18:17:45 UTC（北京时间 12 月 20 日 02:17:45）。公网预检通过，匿名工具请求返回 401，资源发现返回 200，Studio、文件、待审、内省和审批路径均返回 404。此记录写入时等待 Gemini 回调，真实授权与工具调用仍待核对。

- `node src/mcp-local.mjs --project "<合成工程目录>" --oauth` 启动独立回环入口，最长运行 15 分钟。该入口与待审模式互斥，工具只有 `get_project_summary`、`get_timeline`、`validate_plan`。进入工具处理前核对授权的签发方、受众、Gemini 客户端、授权测试主体、有效期和 `openfilm:synthetic:read`。每次请求实时查询内省，撤销可立即生效。已认证调用的诊断记录仅包含时间、方法、工具名和结果状态。
- OAuth 模式使用 `OPENFILM_MCP_RESOURCE`（专用公网 `https://…/mcp`）、`OPENFILM_MCP_ISSUER`、`OPENFILM_MCP_INTROSPECTION`、`OPENFILM_MCP_CLIENT_ID`、`OPENFILM_MCP_SUBJECT` 及 `OPENFILM_MCP_INTROSPECTION_ID`、`OPENFILM_MCP_INTROSPECTION_SECRET`。内省凭据通过运行环境的密钥配置注入。若发行方采用同域自定义元数据路径，可设 `OPENFILM_MCP_AUTH_METADATA`。启动前检查授权码流程、PKCE S256、内省元数据及内省凭据有效性。当前适配 RFC 7662 和 Basic 客户端认证，要求内省结果提供上述绑定字段及 Bearer 类型。JWT 专用提供方接入有待确定实际提供方后评估。[Google OAuth 实现指南](https://developers.google.com/connected-apps/mcp/oauth) · [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- 确认提供方与域名后，使用现有 HTTPS 服务，仅转发精确的 `/mcp` 和受保护资源发现路径 `/.well-known/oauth-protected-resource/mcp`、`/.well-known/oauth-protected-resource` 到这一个回环入口。TLS 终止后将 Host 改写为实际回环 Host，保留 Authorization 和 MCP 头，禁用请求及响应正文日志。公开授权发现及登录流程交给选定提供方。公网转发须有独立到期机制，期限不超过本机监听。开放后先从公网验证匿名请求得到 OAuth 401，发现文档正确，其他地址被拒，再请用户从 **Customize → Connected apps → + Customize** 添加端点。提供方内精确注册 Google 实际回调地址，客户端凭据由用户直接在 Gemini 输入。[Google Developer Mode 接入步骤](https://developers.google.com/connected-apps/mcp/dev-mode/usage) · [入口排查记录](docs/GEMINI-MCP-TROUBLESHOOTING.md)
- 联调证据以 Gemini Event Log 和本机经认证的工具事件相互核对。结束、中止或超时后移除公网转发，停止本次回环入口及专用测试 Studio，复查公网工具已不可达和本机端口已关闭。用户在 Connected apps 断开并按提供方能力撤销测试授权及客户端。当前无真实授权可撤销。

第三阶段本地通过 OAuth 模拟提供方加真实合成工程测试。缺少令牌、错误签发方、错误受众、错误客户端、错误主体、过期令牌、权限不足、提供方不可用及授权撤销均拒绝访问。授权后只列出三项只读工具，工程文件保持原样；待审和写操作被拒，测试计时到期后连接失败。上述结果只覆盖本机行为。

### 免购买域名和第三方身份账号

- Cloudflare Quick Tunnel 分配临时 `trycloudflare.com` HTTPS 子域名，无需购买域名或注册 Cloudflare 账号。Quick Tunnel 不支持 SSE。现有 MCP 的 POST 返回 JSON，GET 返回 405，符合 Google 说明。当前只将官方 Windows x64 `cloudflared 2026.12.2` 下载到 `tests\.tmp`，已核对发行页 SHA-256 并执行 `--version`、`tunnel --help`，未建立隧道。[Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) · [Cloudflared 发行页](https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2) · [Google MCP 接入标准](https://developers.google.com/connected-apps/mcp/server-optimization)
- 本机采用 `oidc-provider@9.16.2`，仅在 `tests\.tmp\oidc-runtime` 安装，使用内存授权状态和每次启动新生成的服务端密钥。复用既有资源服务器和三个工具的允许列表。真实授权码、错误 PKCE、精确回调、授权码防重放、内省、OAuth 撤销和本机撤销已用合成工程在回环测试。早期本机用例因库拒绝 JWK 的附加字段，在诊断中显示过一把未被提供方接受的测试密钥，进程已退出；已改为库接受的 JWK 格式，并屏蔽初始化异常的详细对象。[oidc-provider](https://github.com/panva/node-oidc-provider)
- 在先前批准的 MCP 与资源发现路径之外，自托管方案还需公开 OAuth 元数据 `/.well-known/oauth-authorization-server`、`/.well-known/openid-configuration`，公钥 `/jwks`，授权 `GET /auth`、续接 `GET /auth/<请求>`，令牌与撤销 `POST /token`、`POST /token/revocation`，以及 `GET /interaction/<请求>` 等待页。等待页只显示核对编号，没有登录表单或批准接口。操作者必须在本机终端核对同一编号并输入 `approve <编号>`。内省使用另一个仅回环的监听器，公网转发无内省、Studio、待审页和文件路由。
- 无公网复现命令为 `node --test tests/mcp-oidc.test.mjs`。本机合成工程 CLI 可传 `--origin https://workbench.example.test` 测试代理行为。待明确批准上述 OAuth 公开路径并取得 Google 给出的精确回调后，才运行 `node src/mcp-oidc-cli.mjs --project "<合成工程目录>" --redirect "<精确 Google 回调>" --cloudflared "<tests\.tmp 中 cloudflared 的绝对路径>"`。CLI 只监管本次子进程，入口未准备好时返回 503，从启动起最多 15 分钟，到期或输入 `quit` 关闭网关、隧道和本机授权服务并撤销会话授权。届时再从外网复查关闭。
- Gemini 是否接受手动填写公开客户端 ID、留空 Client secret 且使用 PKCE，以及实际回调地址，仍须真人联调。当前实现固定预注册且关闭动态注册，无第三方身份账号。若界面强制要求客户端密钥，最短替代是在同一自托管提供方加一个仅此次有效的保密客户端，用户经本机安全界面直接将凭据填入 Gemini。实际公网连接前需要用户确认此次新增的 OAuth 公开路径。

## 验证记录

首轮报告保存在 `docs/TEST-REPORT.md`，其中 30 项单测含后加的浏览器打开器测试，另有 1 项启动集成、42 项端到端、21 项独立环境交接。自动化回归使用安装包随附的无头 Chromium 和全新隔离数据目录，Gemini 回复由脚本生成。

本轮通过 32 项工作台和插件单测、1 项真实 Studio 启动测试、1 项本地 MCP 集成、42/42 项剪贴板和导出端到端检查，以及 21/21 项跨隔离 Studio 交接。交接测试覆盖原生打开 API、相同工程 ID 和文件字节、另一 Studio 的编辑保存，以及回到工作台读取。MCP 测试确认合法方案只返回统计，旧版本和其他工程被拒，读取和试运行前后的 film.html 字节相同。

第二阶段复跑 32 项单测和本机 MCP 集成。另用官方 MCP SDK 1.27.1 连接实际 CLI 服务，验证初始化、发现、连续读取素材和时间线、只读预检及待审提交。合成工程验证响应未带本地绝对路径，跨工程和旧版本被拒，读取、试运行、提交及确认前后 film.html 字节相同。通过剪贴板桥接调用原生接口应用并撤销后，时间线内容恢复。复现了原生接口接受不冲突的旧基准编辑。两项 MCP 检查使用各自的合成工程，结束后停止测试服务。

## 人工验收

- 用户已确认工作台在真实 Chrome 中打开。真实 Gemini 网页根据复制的工程快照生成方案，工作台应用后同轨出现两段各 3 秒的视频。用户确认切换和原声播放正常。
- 用户已确认桌面版打开 `data\Projects\未命名` 后，6 秒时间线交接正常。撤销沿用自动化覆盖，省去手工复测。真实桌面验收采用「打开工程」菜单。
- Gemini 自定义 MCP 账号入口和临时 HTTPS 可达性已确认。修复后的真实授权和三项工具调用仍待下一次联调。

## 2026-12-20 12:21（北京时间）· 工具列表排查

- Chrome 中旧应用的 Developer Mode 可以显示 connected，同时 Tool schemas 显示 "Server exposes no tools"。旧隧道早已关闭，未重新连接旧地址。没有历史工具请求记录可以证明上次的故障原因。本次在新应用的安全及隐私风险确认页退出，没有完成 Google 账号授权，也未创建新连接器。
- 修复了一个可复现的兼容性问题。原授权服务器元数据仅声明 openid 和 offline_access，未声明实际需要的 openfilm:synthetic:read。独立客户端省略 scope 时原流程返回 access_denied。现在授权服务器和受保护资源统一声明唯一的合成工程只读权限，省略 scope 默认请求这项权限。仍须 PKCE、本机核对、精确回调和有效授权。拒绝不支持的权限和错误资源。没有增加公开接口。
- 对照测试使用官方 MCP TypeScript SDK 1.27.1 的独立测试客户端。客户端发起自身的测试请求，经临时公网 HTTPS 调用隔离工作台。此测试不调用 Google 账号或 Gemini 模型。省略可选的 scope 和 resource 后完成授权码交换、initialize、tools/list 以及 get_project_summary、get_timeline、validate_plan。读到 4 项合成素材与 1 个片段，新增片段的预检通过，film.html 字节未变。测试令牌撤销返回 200，复查访问返回 401。12:20:53 主动关闭，状态 closed，回环端口关闭，公网入口复查为 530。
- 终端与指定的临时状态文件保留最近 60 个脱敏事件，不保存请求体、授权码、令牌或等待编号。下次如果 Available actions 为空，先查看 authorize、resume、token 的状态，再看 initialize 和 tools/list 是否成功。不要仅依据 connected 提示判定工具发现成功。若 tools/list 已成功，再核对 Developer Mode → Tool schemas → Sync schema。仅在新的有效测试窗口中进行。
- 最终回归 39/39 通过。运行 node --test tests/mcp-oidc.test.mjs tests/mcp-local.test.mjs tests/workbench.test.mjs tests/core.test.mjs tests/bridge.test.mjs tests/examples.test.mjs。下一步需要操作人接受 Gemini 新连接风险提示。勿在使用者不方便操作时提前启动新的限时隧道。

## 2026-12-21 · Gemini 网页实测及本机联调助手

- 真实 Chrome 的 OpenFilmTest 取得令牌后，后续请求未带 Bearer。只读合成服务新增公开的静态工具目录，OpenFilmRead 能看到 3 个工具，但仅看到目录不能判定账号关联。实际工具调用仍须 OAuth。服务端在授权窗口内提供到期受限的轮换刷新令牌，并显式声明工具只读、无破坏性。OpenFilmPilot 实测签发令牌后带 Bearer 的 initialize 和 tools/list 成功，页面显示全部 3 个工具并保存成功。随后 Chrome 退出，尚未看到真实 Gemini 的三项 tools/call 全通过。已主动关停该轮，未清除账号中的临时应用，旧地址不可复用。
- 新增独立本机入口「Gemini 联调助手.cmd」，使用工作台的真实物理路径，默认监听 127.0.0.1:47839。启动助手不会开放公网。开始按钮才启动合成工程和限时隧道。提交精确回调、复制授权页编号和手动确认均在本机完成。原终端模式仍可用。公网网关不接收助手的控制命令。只读工具结果、账号和目录状态分开显示。实时结果见 tests/.tmp/gemini-assistant-status.json，状态对象只保存本轮汇总。
- 本机回归原有 39 项及助手新增 3 项通过。新增集成使用真实隔离 Studio、OAuth 子进程和模拟 Google 客户端，在回环地址走通精确回调、拒绝错号、批准、拒绝重复、三项工具调用、关闭和脱敏检查。合成工程 4 项素材、1 个初始片段 test-shot，预检插入 gemini-check 成功。该测试不代表真实网页调用。下一步在有效窗口选中新的 Gemini 自定义应用，发送页面中的测试指令，核对三项服务端结果及 Gemini 回复。

## 2026-12-21 09:42（北京时间）· 真实 Gemini 三项调用验收通过

- 用户在 Chrome 使用 Gemini 网页，以 Openfilm Workbench Local 连接助手生成的本轮临时地址。真实授权、带授权的工具发现均通过。服务端收到 get_project_summary、get_timeline 和 validate_plan，三项均返回 ok，未授权调用数为 0。Gemini 回复与合成工程一致，素材 4 项、原片段 1 个、首片段 test-shot，预检 ok 为 true、stats.inserted 为 ["gemini-check"]、warningCount 为 0。仅试运行，未应用剪辑。
- 09:42:26 主动结束，状态 closed，公网资源发现复查 HTTP 530。已按要求移除 OpenFilmPilot、OpenFilmRead、OpenFilmTest 和核实过旧域名的 Trycloudflare，保留 Openfilm Workbench Local。保留的连接器对应已失效的地址，不能直接复用，下一次需要重新连接或使用稳定域名。
- 此次验收覆盖真实网页对合成工程的只读访问和预检。未测试对日常工程的访问、写入或无人值守的多轮剪辑。

## 2026-12-21 · 同一 Gemini 对话的五轮自然语言验证

Chrome 网页端 Gemini Helium，在新对话中仅第一轮选择 OpenFilmRounds，后续四轮直接追问。没有提供工具名、字段或示例方案。终端模式的脱敏事件与网页输出对照如下，时间为北京时间。调用前的匿名探测返回 401，不计入下表。

| 轮次 | 时间 | 用户意图 | 实际成功调用 | 网页结果 |
| --- | --- | --- | --- | --- |
| 1 | 10:16:44、10:16:49 | 查询素材及源时长 | get_project_summary、get_timeline | 列出 4 个文件，源时长缺失 |
| 2 | 10:17:54 | 查询当前时间线 | get_timeline | 1 轨 1 段，test-shot 为 0–1 秒 |
| 3 | 10:18:14 | 追加第二个视频前 3 秒，音乐 30%，只预检 | validate_plan | 预计 4 秒，1 条警告 |
| 4 | 10:19:37 | 改为追加 2 秒、音乐 20%，再次试算 | validate_plan | 预计 3 秒，1 条警告 |
| 5 | 10:20:04、10:20:24 | 重读工程再复查 | get_timeline、validate_plan | 实际 1 秒，预计 3 秒，1 条警告 |

合计 7 次成功调用，证明一次选择连接器后可在同一会话按用户追问连续使用。第 3 至 5 轮明确要求试算或复查，未验证无提示自主循环、长期连接或真实写入。时间线版本始终为 d84d571bbbd7a44e，复核期间 film.html 哈希未变。临时隧道设为 15 分钟自动关闭，连接器保留的临时地址到期后失效。

追加询问 Gemini 展示方案，在同一合成快照本机重放。音乐使用 track 1 和 at 0 时，因该轨原本不存在，编译器转成 newTrack 1，产生 1 条警告。显式使用 newTrack 1 后警告为 0，两种编译结果完全相同。服务端未保存原始参数，这一诊断基于 Gemini 事后展示的 JSON。

### 修复源时长缺失导致的越界漏检

OpenFilm 0.5.7 的 listFiles 未返回源时长。实测原预检接受从 6 秒素材截取 9 秒。工作台现用随附 ffprobe 对经路径校验的本地音视频只读探测，按文件状态在本次工程绑定内缓存。冷启动探测受并发、超时和格式限制。图片以及无法测量的素材不输出 dur，未知时长仍无法据此保证截取未越界。未改变公网权限。

本机回归 43 项通过，覆盖合成素材 5、6、20 秒、图片无时长、6 秒边界通过、9 秒越界拒绝、损坏素材和同名替换。五轮网页实测发生在修复前，修复后的时长已在本机 MCP 验证，待下次网页连接复核。

## 2026-12-21 · 真实 Gemini 提交待审、应用与撤销验收

本轮使用新版 **Gemini 联调助手** 和一次性临时 HTTPS 入口，在 Gemini Developer Mode 中保存自定义应用 `OpenFilmReview`。真实网页完成 OAuth，成功调用 `get_project_summary`、`get_timeline`、`validate_plan` 和 `submit_plan`，助手调用记录为 4/4。Gemini 读取到合成工程 `Synthetic Gemini` 的 4 项素材、1 秒原时间线和 revision `d84d571bbbd7a44e`。

提交方案只进入本机待审队列，未直接写盘。方案保留原片段，在视频轨 0 的 1 秒处插入 `clip-b.mp4` 前 2 秒，并在新音频轨插入 `music.mp3` 的 0–3 秒、音量 0.2。编辑器待审页显示新增 2 段、轨道 1 → 2、预计 3 秒。展开实际操作核对后，在隔离编辑器点击 **确认并应用**，时间线显示 3 秒、V1 片段 1 秒 + 2 秒、A1 音频 3 秒。随后点击 **撤销本次修改**，编辑器恢复为 1 秒、单视频轨的 `clip-a.mp4`，磁盘工程未保留本次修改。

联调结束后点击助手 **结束联调**。助手显示本轮已结束、授权及临时地址已失效。该验收只覆盖合成工程和一次人工确认，不代表日常工程访问、素材上传或无人值守连续剪辑已经开放。Gemini 连接器 `OpenFilmReview` 仍保存在账号中，但本轮临时 URL 到期后不可复用。

### 2026-12-21 · 真实 Gemini 源时长与越界复核

随后开启了一次独立的 15 分钟只读窗口，保存连接器 `OpenFilmReadVerify`。Gemini 真实调用 `get_project_summary` 和 `get_timeline` 成功，读取到 `assets/clip-a.mp4` 源时长 5 秒、`assets/clip-b.mp4` 源时长 6 秒、`assets/music.mp3` 源时长 20 秒，图片 `title.png` 没有源时长字段。它随后调用 `validate_plan` 预检 `clip-b.mp4` 的 `time: [0, 9]`，服务端返回 `ok: false` / `INVALID_REQUEST`，没有提交和写入工程。助手记录工程摘要与时间线成功，越界预检按拒绝结果记录，窗口已主动结束且临时地址失效。

### 2026-12-21 · TrailerVerify 复杂工程只读验收

用户将本地测试样本工程复制为工作台隔离工程 `data\Projects\TrailerVerify`。原工程未修改。工作台只读绑定成功，OpenFilm 0.5.7 返回工程 `TrailerVerify`、8 秒时长、8 条轨道和 16 个片段。MCP 能识别字幕轨、文字页面、前端动画页面、嵌套时间线、图片贴纸、视频速度/倒放/淡出、背景音乐、音效和口播音频，所有引用素材均在工程内并成功探测源时长。

在不写入工程的情况下完成两次预检。追加 `assets/bulletTime.webm` 的 0–0.5 秒到现有视频轨 4 的 8 秒处通过，预计时长 8.5 秒且 `warningCount: 0`。同一位置请求 0–9 秒被拒绝。预检前后 `film.html` SHA-256 均为 `60D5783C7BF72A2B1875C93516B35F8BB7F7504E1B7C1FC3F6EB0337F3D6F71F`。下一步如需真实写入，只应在该副本上做一次追加片段并立即撤销，暂不修改字幕、关键帧、转场或嵌套时间线。

### 2026-12-21 · TrailerVerify 最小应用与撤销验收

在 `TrailerVerify` 隔离副本中通过现有 OpenFilm 编辑器入口应用了一个最小方案：将 `assets/bulletTime.webm` 的 0–0.5 秒追加到视频轨 4 的 8 秒处。编辑器结果窗口显示新增 1 个片段、轨道数保持 8、成片约 8.5 秒。随后点击 **撤销本次修改**，编辑器恢复为 8 秒原时间线。撤销后重新读取工程得到 revision `60d5783c7bf72a2b`、8 条轨道和 16 个片段，`film.html` SHA-256 恢复为 `60D5783C7BF72A2B1875C93516B35F8BB7F7504E1B7C1FC3F6EB0337F3D6F71F`。字幕、关键帧、转场、嵌套时间线和音频轨均未被改动。

### 2026-12-21 · 真实 Gemini 读取 TrailerVerify 并做对照预检

本轮通过工作台的 mcp-oidc-cli.mjs 显式指定 --project，绑定已打开的隔离工程副本。该模式只允许工程摘要、时间线和预检，不能与 --review 组合。联调助手仍使用 --fixture，待审功能仅供合成工程。全程未上传音视频、图片或页面文件。

首次配置误用了测试示例回调，在授权前关闭。重试时从 Gemini 的 Copy redirect URI 获取该域名对应的完整地址，核对等待页和本机编号后完成 OAuth。格式校验通过无法证明回调属于本轮，禁止用测试用例或旧连接器的回调替代。

临时连接器 TrailerVerifyReadOnly 列出了全部三项只读工具。Gemini 报告 8 秒、8 轨、16 个片段及 11 项素材，与本机一致。五个 WebM 均为 2.5 秒，配乐、音效和口播分别为 8、0.45、3 秒。两项 HTML 页面和一张图片没有固定源时长。以下四次请求均有服务端记录，时间为北京时间。

| 时间 | 调用 | 结果 |
|---|---|---|
| 13:46:01 | get_project_summary | 成功 |
| 13:46:01 | get_timeline | 成功，版本 60d5783c7bf72a2b |
| 13:46:17 | validate_plan，轨 4 第 8 秒追加 bulletTime.webm 的 [0, 0.5] | 通过，预计 8.5 秒，0 警告 |
| 13:46:17 | validate_plan，只有取用范围改为 [0, 9] | 拒绝，Gemini 显示 INVALID_REQUEST 和通用校验错误 |

13:46:25 主动结束，状态为 closed / operator_exit。回环端口已停止监听，公网旧地址复查返回 HTTP 502。未提交方案，film.html 的 SHA-256 与上文撤销后的值一致。账号中保存的临时连接器已无法访问本机。

关闭公网后改进了 MCP 越界提示。对同一副本本地复测，[0, 9] 会明确给出 tvprobe、time[1]、9 秒以及 2.5 秒上限，[0, 2.5] 恰好到达源末尾可通过，预计成片 10.5 秒。此提示仅做了本地验证。常规测试 32 项、Gemini 测试 14 项全部通过。下一次可验证 Gemini 能否根据越界提示自行修改并再次预检。
### 2026-12-21 · TrailerVerify 纠错和本机待审入口

助手新增「TrailerVerify 纠错与待审」模式。打开 [本机测试入口](http://127.0.0.1:47839/#trailer) 可以预选该模式，点击开始才会启动临时入口。只从工作台指定样本读取经 SHA-256 核对的 15 项输入，每次在 tests/.tmp 下创建独立 Studio 和全新工程 ID。日常 OpenFilm 与工作台样本均不接受待审写入。显式 --project 仍禁用 --review。ZIP 不带工程和联调运行依赖。

测试固定使用一组 props 操作。第一份将 cut-8-C 移至 6.5 秒、cut-7-D 移至 7 秒并故意把源出点设成 9 秒，bgm 音量降至 0.2。必须先预检并收到该片段的越界拒绝，再仅把出点修正为 2.5 秒并预检通过。服务端拒绝跳过纠错或更换方案的提交。工具只返回待审，操作员在临时编辑器点击确认才应用。关闭结果弹窗后可播放，再从顶栏撤销。助手观察到实际文件变化并随后逐字节恢复时显示已恢复。自动检查无法判断操作员是否在 Gemini 中额外发言，验收时还需确认只发了一次消息。

常规测试 32/32，Gemini 回归 16/16。模拟 OAuth 客户端通过了拒绝、纠正、只准同一方案提交的验证。在独立 Chromium 中，真实 OpenFilm 编辑器待审不写入，应用后只有两段位置和 bgm 音量变化，仍为 8 秒、8 轨、16 个片段。点击完成后从顶栏撤销，主时间线哈希、版本、结构完全恢复。另用模拟进程检查了助手页面的模式选择、测试指令和连接链接。此处记录的是本机验收，真实 Gemini 单轮纠错和人工试听仍待本轮用户操作。

### 2026-12-21 · TrailerRepair 真实 Gemini 纠错与本机应用

用户在 Chrome 授权了本轮临时连接器。北京时间 14:28，助手记录 correction=corrected，工具已读取摘要和时间线，匹配的 9 秒越界预检被拒绝后，相同方案仅修正出点至 2.5 秒并通过。随后 Gemini 网页显示 submit_plan 单次权限弹窗，此时后端尚未收到提交，测试时间线仍与基准一致。之后四项工具均返回成功，待审队列进入 pending。14:29:26 编辑器回执为 applied。

应用后对比隔离副本和基准 film.html，只有三条媒体元素变化。cut-8-C 从 7.5 秒移至 6.5 秒，原有淡出随该镜头移动；cut-7-D 从 6.5 秒移至 7 秒，配乐音量从 0.55 降到 0.2。片尾原有的淡出现在位于倒数第二个镜头，试听时需留意。应用后副本 SHA-256 为 C3F103CAAFA8C74AA082B78B8AA74B593AC290203F6C2E86F8CF7020C6729662。基准文件仍为 60D5783C7BF72A2B1875C93516B35F8BB7F7504E1B7C1FC3F6EB0337F3D6F71F。此轮验证的是预设指令下的纠错和本机确认流程。
14:33:25 助手报告 restored，独立复核临时副本和工作台样本的 film.html 哈希均与基准一致。14:34:13 已主动关闭临时入口，助手显示 closed / operator_exit，旧公网地址复查 HTTP 502。未把本次改动交接到日常桌面版。工作台支持将正式工程文件夹交给桌面版打开，两个编辑器不实时同步。未验证用户对画面和声音的评价，也未独立核对网页消息总数。

### 2026-12-21 · 从工作台交给桌面版

顶栏「交给桌面版」和原有 CMD 共用本机交接逻辑。插件通过 Studio 的 pluginApi 解析工程，浏览器只提供工程 ID 和时间线版本。连接前后核对磁盘身份和版本，核验日常桌面 PID、回环地址、app 标志和 home。未运行时尝试启动默认安装的 OpenFilm.exe。原生 /api/open 返回的工程路径与身份通过检查后才报告成功。桌面窗口不可见时仍可能需要从最近工程中选择。没有新增 MCP 工具或公网路由。

常规工程交接同一文件夹，关闭成功提示后当前页返回工程列表。其他标签页没有跨进程锁。临时联调工程先保存独立副本到默认 data/Projects，保留媒体、字幕、嵌套时间线和设置，排除原身份和历史。同一轮同一版本复用已有副本，不回滚桌面上的后续修改。请在撤销前交接。

本机通过常规 43 项、启动器 1 项、Gemini 16 项、跨环境交接 21 项、剪辑与导出 42 项、新增按钮流程 1 项。按钮测试使用 960 像素宽的 Chromium 和两个隔离 Studio，替换桌面定位器。已只读核验本机运行中的日常桌面身份，未切换它的当前工程。冷启动真实 Electron 窗口与前台显示仍待人工验证。独立重放上轮已批准的三个片段改动，副本主时间线 SHA-256 与上轮应用后完全相同，基准未变。新版已同步到本机独立工作台。

### 2026-12-21 · 已运行的 OpenFilm 0.5.7 桌面版交接验收通过

用户截图显示 TrailerVerify-Review 独立副本已在桌面剪辑页打开，8 秒时间线可见，包含字幕、标题、动画、贴纸、嵌套片段和音视频轨。交接前桌面端查询该副本返回 404，交接后同一工程 ID 的只读设置接口已成功返回。副本 film.html 的 SHA-256 与上轮 Gemini 应用后相同，基准时间线哈希未变。副本从 6.5 秒开始为 slowMo，7 秒切到 bulletTime，配乐基础音量为 0.2，保留原有关键帧。

本轮使用已运行的桌面版和本机重放的独立副本。未测试退出后自动启动桌面版、0.5.8 兼容性或跨窗口实时同步。未升级应用，未修改基准工程。
