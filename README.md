# OpenFilm AI 剪辑工作台 v0.3.2（网页版 Gemini × OpenFilm 0.5.7 / 0.5.8 · Windows & macOS）

让 **网页版 Gemini** 通过「**原生附件看画面/听节奏 + `@OpenFilmCut` MCP 自动控时间线与编写 HTML/Canvas 代码动效**」双通道，在安全隔离的独立工程副本上完成剪辑，并**免网页审核自动直推本机 OpenFilm 桌面版**实时预览与多轮迭代。

- **零 API Key 开销**：直接使用网页版 Gemini 会员对话与自定义 MCP 连接器（`@OpenFilmCut`）。
- **原工程 100% 只读保护**：自动在 `data\sessions\review-******\` 建立独立副本，带 `rev` 版本锁与原子回滚，绝不篡改原工程。
- **可调关键帧拼图与 5 种音频抽取**：内置一键抽帧面板（支持自由调节 1～36 最少/最多帧数、抽帧间隔，附带时间轴橙色鼓点波形图或导出 `.mp3` 音乐/口播原声）。
- **完整 2.0 剪辑、内置音效配乐与代码动效协议**：支持镜头剪切/变速/音量包络、`fit: "cover"`、OpenFilm 原生转场（`cut-*` / `dip-*` / `move-*` / `dissolve`）、内置中文字幕/标题动画（`op: "text"`）、**OpenFilm 内置 5,792 种 CC0 免费音效 + 1,239 首 CC0 配乐搜索与导入**（`op: "sfx"` / `op: "library"`，中英文检索直达桌面版素材库）以及任意离线 HTML / CSS / SVG / Canvas 2D / WebGL 代码动效页面（`op: "page"`，`window.film` 协议）。
- **自带可视化流程图与实操教程**：工作台网页内置 5 步实时联动操作流程图、SVG 双通道架构图、`submit plan` 授权提示与一键复制实战提示词。

---

## 快速上手（Windows 10 / 11 & macOS Apple Silicon / Intel）

### 前置环境

1. 已安装 **OpenFilm 0.5.7 或 0.5.8** 桌面版（Windows 默认 `C:\Program Files\OpenFilm`，macOS 默认 `/Applications/OpenFilm.app`，工作台直接复用其自带的 Node 与 FFmpeg 运行时）。
2. 已安装 **Node.js**（仅首次运行环境脚本安装 `oidc-provider` 依赖时需要 `npm`）。
3. 拥有一个免费的 **[ngrok](https://dashboard.ngrok.com/) Authtoken**（每台电脑使用自己的凭据：Windows 加密保存在当前账户 `%LOCALAPPDATA%\OpenFilmAIWorkbench\ngrok.dpapi`，macOS 加密保存在当前登录用户的**系统钥匙串 Keychain**，绝不进入代码仓库）。
4. 网页版 Gemini 账号已开启自定义连接器入口（打开 `https://gemini.google.com/devmode` 开启 Developer Mode 后可访问 `https://gemini.google.com/customize/connectors`）。

### 第一步：首次配置环境（仅需运行一次）

克隆仓库或解压发布包后：
- **Windows**：双击根目录的 **`首次配置运行环境.cmd`**（自动执行 `scripts\setup-env.ps1`）
- **macOS**：双击根目录的 **`首次配置运行环境.command`**（自动执行 `scripts/setup-env.sh`；*若首次双击浏览器下载的解压包提示“无法验证开发者”，在 Finder 中按住 `Control` 右键点击该文件 → 选「打开」即可，或在终端运行一次 `xattr -cr .`*）

自动完成以下 4 步：
- 自动检测本机 OpenFilm 安装路径（Windows `Program Files` / macOS `/Applications/OpenFilm.app`）；
- 自动安装 OAuth 依赖 `oidc-provider@9.16.2` 到 `tests/.tmp/oidc-runtime`；
- 自动下载并校验官方签名版 `ngrok`（Windows 核对 `ngrok, Inc.` Authenticode 数字签名，macOS 自动匹配 `arm64`/`amd64` 并核对 Apple Developer ID `codesign` 数字签名）；
- 自动弹出本机密码框加密保存你的 `ngrok Authtoken`（Windows DPAPI / macOS Keychain），并执行 `doctor` 环境自检。

### 第二步：选择工程并连接 `@OpenFilmCut`

1. 在 OpenFilm 桌面版中将素材导入工程 `assets/` 并保存。
2. 启动连接工作台：
   - **Windows**：双击 **`用 Gemini 剪辑工程.cmd`**
   - **macOS**：双击 **`用 Gemini 剪辑工程.command`**
   - 可直接在输入框粘贴工程文件夹路径（或 `film.html` 路径），也可点「浏览文件夹…」在系统窗口（Windows 地址栏窗口 / macOS 原生 Finder）中选择；
   - 若之前勾选过记住授权，直接点顶部的 **「继续上次剪辑」** 即可秒连。
3. **准备 ngrok。** Agent 可以下载并校验官方 ngrok、打开官方控制台和本机安全输入框。请接管浏览器，亲自在 ngrok 登录并复制 Authtoken，只粘贴到本机安全输入框。凭据由 Windows DPAPI 或 macOS 钥匙串保存，工作台页面只显示配置状态。等待输入期间可以刷新工作台。若取消，可重新打开安全输入框。
4. 进入连接工作台后（页面顶部带有实时高亮的 **5 步操作流程图**，第 1 步内置 **自动注册首次绑定向导** 与 `ngrok` 环境自检提醒）：
   - 勾选「记住本工程授权（最长 30 天）」，点击 **「开启本次连接」**（或第 1 步内的「立即开启本次连接」）；
   - **首次登记连接器（已支持 Google 回调白名单自动注册）**：若看不到 `+ Custom`，先点页面上的 `打开 Gemini Developer Mode ↗` 开启开发者模式；随后打开 `gemini.google.com/customize/connectors` → `+ Custom`，粘贴工作台显示的 **`MCP Server URL`** 直接点 **「下一个 / Next」**（无需展开其他设置填写 Client ID 或手动复制回调 URI），将弹出的 **16 位核对编号**粘回工作台第 2 步批准，最后保存名称为 **`OpenFilmCut`** 即可（同时向下兼容旧版手动 `openfilm-project` 连接器）。
   - *提示：若重连旧 `OpenFilmCut` 时右侧「工具同步」显示“待同步”，点击第 2 步自动出现的 `打开 Gemini Developer Mode → Sync schema ↗` 同步一次即可。*

### 第三步：一键抽关键帧/音频 → Gemini 剪辑 → 直推桌面版

1. 在工作台第 3 步点击 **「生成关键帧并打开文件夹」**（需要调帧数或提取 `.mp3` 音乐/口播时，先点旁边的 **「调整抽帧与音频 ▾」**）。
2. 在自动弹出的资源管理器窗口按 `Ctrl+A` 全选图片/音频拖入网页版 Gemini 对话框（注意网页版单次上限 10 个附件），再回工作台点 **「复制附图说明（发给 Gemini）」** 粘贴。
3. 在 Gemini 输入 `@OpenFilmCut` 并选中，发送剪辑与动效需求（可直接复制工作台教程里的实战提示词模板）。
4. 当 Gemini 预检通过、弹出 **「要允许 Gemini 使用 “submit plan” 吗？」** 卡片时（此时工作台右侧也会实时高亮提醒），点击 **「始终允许」**（推荐，后续多轮连续修改免重复点击）或 **「允许一次」**。
5. 方案会自动写入独立副本并**直推刷新到本机 OpenFilm 桌面版**；想改节奏、换镜头、加转场或改代码动效，**直接在同一个 Gemini 对话里继续说修改要求**即可连续迭代。需要回退可在 OpenFilm 桌面版按 `Ctrl+Z` 或使用「版本历史」。

---

## 工程连接器细节与补充说明

若助手显示「等待回调」，读取工程会返回 401。即使 Gemini 的菜单显示 Use now，也需要先在已有 OpenFilmCut 中重新关联；若设置页未提供 Copy redirect URI，浏览器打开授权页时会返回 409 并仅显示规范 Google 回调供手动复制（不会自动登记或授权），将其粘入本机助手第一步提交后刷新授权页，再核对编号并在本机确认。不要把浏览器地址栏中的完整授权链接当成回调。

首次在 Gemini 的 Connectors → + Custom 登记为 **OpenFilmCut**，在 Additional settings 填入助手提供的客户端 ID，密钥留空。点 Copy redirect URI，把回调粘入本机助手并提交，再回 Gemini 点 Next。只在本机核对授权页编号。若 Gemini 提示同一地址已经登记，先查看同域名下的旧连接器。TrailerCreative 重连仍请求测试权限，无法授权真实工程。

成功换取令牌后，本机按域名分别记录工程和测试连接器的回调地址。默认启动及 `--existing` 仅尝试复用工程回调，缺失时进入首次登记。更换工程连接器后可以用 `--fresh` 重新登记。未勾选「记住本工程授权」时，每次工程会话都需要新授权且不保留工程令牌。持续授权只绑定当前副本，不会借用测试连接器的回调或授权。排查 HTTP 400 时查看本机助手的提示，勿分享完整授权链接。

本机集成测试使用 `node --test tests/city-cut.test.mjs`。`npm run test:gemini` 也包含此项。测试使用真实隔离 Studio 和模拟 OAuth 客户端，外部隧道由回环测试进程替代；真实网页版 Gemini 验收仍待完成。

## TrailerVerify 合成样本联调（Windows）

日常剪贴板模式仍用 **启动工作台.cmd**，不会连接公网。要让 Gemini 为 TrailerVerify 设计剪辑，双击 **启动 Gemini 工作台.cmd**。这个入口启动本机工作台并打开助手，首次需要点击「连接 Gemini」。如已有可续用的本机授权，再次双击这个专用入口会尝试自动连接。

1. 首次在助手核对「TrailerVerify 自由剪辑」「ngrok 固定地址」「记住授权」，点击「连接 Gemini」。点击「打开 Gemini 连接器」，在会员账号里添加自定义应用。URL 和 Client ID 从助手复制，Client secret 留空。点 **Copy redirect URI**，把回调粘贴到助手第一步，提交后再回 Gemini 点 **Next**。
2. 如出现 ngrok 提示，核对域名后继续。将等待页的 16 位编号粘至助手第二步，点击「核对并批准」，回原页点「检查确认结果」。将应用保存为 **TrailerCreative**。
3. 在 Gemini 新对话输入 @ 并选中 TrailerCreative，将助手里的测试指令粘入。要让模型看画面和听声音，可手动附上本机 `data/exports/TrailerVerify-Original-8s.mp4`。MCP 只发送结构和元数据。模型选择剪法，预检通过后才可将相同工程、版本与操作提交待审。
4. 在助手点击「打开 TrailerVerify 测试副本」，核对实际改动再确认。要保留成片，断开前先点「交给桌面版」。每次启动都会从 15 项已核验的输入建立独立副本，未交接的上次剪辑不会自动带入下次。

点「断开连接」或运行 **停止工作台.cmd** 关闭入口。仅关标签页仍保持连接。勾选记住时，合成样本的固定入口随工作台运行，授权最长 30 天，访问令牌与该授权周期一致并支持刷新。助手断开后可点「忘记授权」，旧令牌随即作废，ngrok 凭据与回调保留。Google 也可能要求重新关联。工作台停止、被替换或健康检查失败时，助手会关闭固定入口。普通临时模式最长 2 小时。

固定模式需要已安装的 OpenFilm、基准样本、Node 24、`npm install --prefix tests/.tmp/oidc-runtime --no-save oidc-provider@9.16.2` 和已签名的 Windows x64 ngrok 3.39.16（放在 `tests/.tmp/ngrok-runtime/ngrok.exe`，启动时核对 SHA-256）。通过 `pwsh -STA -File scripts/configure-ngrok.ps1` 在本机窗口保存凭据。授权与凭据由当前 Windows 用户保护，存放于 `%LOCALAPPDATA%\OpenFilmAIWorkbench`，不随代码包分发。

## Gemini 联调助手（本机测试版）

双击根目录的 **Gemini 联调助手.cmd**，或运行 `npm run gemini`，在会员账号所在 Chrome 中打开 [本机助手](http://127.0.0.1:47839/)。只打开助手不会启动隧道。普通剪辑仍使用下方「启动工作台」。

1. 点「开始联调」，在 Gemini 添加自定义连接器，填写新地址与客户端 ID，密钥留空。把 Copy redirect URI 复制的内容粘回助手并提交。看到「回调已接受」再点 Next。
2. 确认本轮域名和风险提示，将原授权页的 16 位编号粘回助手，点「核对并批准」，再回到原页点「检查确认结果」。等待页编号约 2 分钟有效。保存时给应用起一个可辨认的新名称。
3. 在 Gemini 新对话键入 @ 并选中本轮应用，发送助手里的测试指令。只有工程摘要、时间线、方案预检三个工具实际返回成功才显示 3 / 3。测试完成请点「结束联调」。仅关闭网页不会停止隧道。Cloudflare 每轮最长 2 小时，下一轮需换新地址和回调。

助手只在本机提供控制界面。默认只读模式开放三项工具。三种待审模式额外允许提交方案，必须在本机编辑器确认才会应用。依赖本机 `tests/.tmp/oidc-runtime/node_modules/oidc-provider` 9.16.2 和已校验的 `tests/.tmp/cloudflared-2026.12.2.exe`。这两个运行依赖未打进通用 ZIP。可通过 `npm run test:gemini` 在不开放公网的情况下验证。脱敏结果在 `tests/.tmp/gemini-assistant-status.json`，不存回调地址、核对编号或令牌。

### TrailerVerify 单轮纠错与待审

在已登录 Gemini 的 Chrome 打开[纠错测试](http://127.0.0.1:47839/#trailer)，确认选中「TrailerVerify 纠错与待审」，再开始联调。该模式只使用工作台 `data/Projects/TrailerVerify` 中预先核验过的 15 项文件。每轮新建一个本机副本和独立 Studio，不复制旧工程身份、缓存和历史。缺少基准文件或文件内容已变时，联调会在启动隧道前停止。通用 ZIP 不含测试工程。

1. 按上方步骤授权，保存为 `TrailerRepair`。在新对话用 @ 选中它，把助手里的「复制测试指令」粘贴并发送一次。不要追加修正值。
2. 本轮用固定剪辑方案验证纠错。首次出点故意设成 9 秒，助手要求先收到对应的越界拒绝，再收到同一组操作修正出点后的成功预检。跳过失败、换方案或改动其他参数均不能进入待审。4 / 4 只表示工具调用，应用和撤销另行核对。
3. 点助手右侧「打开 TrailerVerify 测试副本」。结果应为 8 秒、8 轨、修改 3 个片段，无新增和删除。展开明细核对末尾镜头顺序和配乐音量。点「确认并应用」→「完成」，播放最后 1.5 秒，再点顶栏「撤销本次修改」。助手核对主时间线文件恢复后，点击「结束联调」。结果有异可点「丢弃方案」。
4. 本次测试验证给定步骤下的自主修正。真人仍要核对 OAuth、批准编辑、看成片与撤销。素材内容留在本机，Gemini 会收到工程元数据、相对素材路径和时间线结构。

## 常规剪辑工作台

工作台独立运行，浏览器里使用 OpenFilm 原生剪辑界面。顶栏提供
**复制工程给 AI**、**应用 AI 剪辑方案** 和 **交给桌面版**。你在网页版 Gemini 里粘贴工程信息、写要求、按需上传音频/参考视频，
把 Gemini 输出的 JSON 剪辑方案复制回来，工作台校验后用 OpenFilm 原生能力写入时间线，可播放、可手动调整、可撤销、可导出。

- 使用网页版 Gemini 的会员额度，不需要 API Key、MCP 或浏览器自动化。
- 工作台使用独立的数据目录、端口和插件目录。只有主动交接时才会连接日常桌面版，工作台不会结束桌面版进程。
- 不需要额外安装 Node / ffmpeg：直接复用已安装的 OpenFilm 0.5.7 或 0.5.8 自带的运行时。

```
双击 启动工作台.cmd
  └─ 启动器：定位 OpenFilm 0.5.7 或 0.5.8 → 在 data\ 里准备隔离环境 → 后台启动 OpenFilm Studio → 浏览器打开原生界面
        ├─ 浏览器：OpenFilm 原生「项目」页 / 剪辑界面（新建工程、拖入素材、预览、导出、版本历史）
        └─ 剪辑界面顶栏：复制工程给 AI / 应用 AI 剪辑方案 / 交给桌面版（工作台专用插件 data\Skills\web-ai-bridge）
```

---

## 1. 首次使用

前提：本机已安装 **OpenFilm 0.5.7 或 0.5.8**（默认 `C:\Program Files\OpenFilm`），Windows 10/11，默认浏览器为 Chrome 或 Edge。

1. 双击 **`启动工作台.cmd`**。
   - 第一次约 2–5 秒；控制台窗口一闪而过是正常的，启动器优先在 Chrome 中打开 OpenFilm Studio 的「项目」页，找不到 Chrome 时使用 Windows 注册的默认浏览器。
   - 若浏览器没有自动弹出，再双击一次即可（会复用已在运行的工作台并再次打开浏览器）；也可以执行 `node src\launcher.mjs open`，或把控制台里打印的地址手动粘贴到浏览器。
   - 不需要在「社区」里手动启用插件：启动器已把工作台专用插件放到 `data\Skills` 并在 `data\home\prefs.json` 中授权。
2. 在原生「项目」页点 **新建项目**（或 **打开文件夹**），进入剪辑界面；把本地视频/图片/音频拖入素材区（或用界面的导入按钮）。
   - 素材被复制进工程目录 `data\Projects\<工程名>\assets\`，快照里会带上真实时长、分辨率、帧率。
3. 点剪辑界面右上角 **复制工程给 AI**，底部提示已复制（N 个素材，M 个片段）。
   - 若弹出「请手动复制」窗口，说明浏览器不允许自动写剪贴板，在窗口里 Ctrl+A、Ctrl+C 即可。
4. 打开 `gemini.google.com`，新建对话，粘贴；在末尾「## 我的剪辑要求」下写要求（需要理解画面/音乐/情绪时，在 Gemini 里手动上传对应素材）。
   模板与写法见 `docs\GEMINI-PROMPT.md`。
5. 等 Gemini 输出 ```json 代码块，点代码块复制按钮（或选中整段回复 Ctrl+C）。
6. 回到工作台点 **应用 AI 剪辑方案**：
   - 成功：弹出「已应用 AI 剪辑方案」，时间线立刻刷新；可直接点 **撤销本次修改**。
   - 浏览器询问剪贴板权限时选 **允许**；若读不到剪贴板，会弹出粘贴框，把 Gemini 的回复粘贴进去点 **应用**。
   - 校验不通过：时间线不变，弹窗列出中文原因，可点 **复制错误给 AI** 粘回 Gemini 修正，或把修正后的方案粘贴到弹框下方直接应用。
7. 预览、手动调整、多轮增量：再点 **复制工程给 AI** 把最新时间线给 Gemini，重复 4–6。
8. 导出：用剪辑界面原生的导出功能；默认导出到 `data\exports\`（导出对话框里也可以选别的文件夹）。

## 2. 关闭、重启与备份

- **完全关闭**：双击 **`停止工作台.cmd`**（请求本工作台的 Studio 在空闲时正常退出。有导出等任务进行时需等任务完成后再停止）。
- 直接关闭浏览器标签页**不会**停止后台 Studio；下次双击 `启动工作台.cmd` 会复用它并打开浏览器。
- 工作台的全部数据都在 **`data\`** 一个文件夹里：
  - `data\Projects\` 工程库（每个工程一个文件夹，含 `film.html`、`assets\`、`.openfilm\`）
  - `data\home\` Studio 设置、授权（`prefs.json`）、`run.json`、日志（`logs\`）
  - `data\Skills\web-ai-bridge\` 工作台专用插件
  - `data\Saved\`、`data\exports\`（默认导出目录）、`data\trash\`（工作台内删除的工程/文件进这里）、`data\logs\`
- 备份/迁移：关闭工作台后复制整个 `data\` 即可；删除 `data\` 即恢复出厂（会丢失工作台里的工程，请先确认）。
- 端口：默认固定 **4797**（Studio 实际占用 4797–4799 三个端口）。被别的程序占用时自动改用 5100–5183 里第一组空闲的三个端口，**不会**去结束占用端口的程序。换端口后浏览器本地存储里的「上次撤销」记录在新端口读不到（用顶栏「版本历史」即可）；端口空出来后重启会回到 4797。

## 3. 交给 OpenFilm 桌面版继续编辑

在工作台剪辑页等时间线保存完成，点顶栏 **交给桌面版**。工作台会连接已运行的 OpenFilm，必要时尝试启动默认安装的桌面版。切到 OpenFilm 查看目标工程。如果桌面窗口没有切换，在最近工程中选择弹窗写明的工程名。旧版工作台更新后需先停止再启动一次。

- **常规工程**直接打开同一个工程文件夹。关闭交接提示后，工作台返回工程列表。两个编辑器没有实时同步，请先在桌面版关闭该工程，再回工作台打开它。其他已打开的标签页请停止编辑。
- **临时联调工程**会先将当前已保存的版本复制到 `data\Projects\<工程名>-Review-…`，再交给桌面版。想保留 AI 改动，应在应用之后、撤销之前点按钮。联调页仍能撤销，独立副本保持不变。同一轮同一版本再次交接会打开已有副本，保留桌面版后续编辑。
- 也可双击 **`在桌面版打开工程.cmd`** 选择工作台工程，或在桌面版用 **文件 → 打开工程** 选择对应文件夹。交接不会给 Gemini 新增工具或权限。

## 4. 隔离边界（为什么不会影响日常 OpenFilm）

启动器在启动 Studio 前会**清空所有继承的 `OPENFILM_*` 环境变量**，再显式设置：

| 变量 | 工作台里的值 | 作用 |
|---|---|---|
| `OPENFILM_HOME` / `OPENFILM_SHARED_HOME` | `data\home` | Studio 设置、授权、`run.json`、密钥、日志；共享偏好（如日常库位置）也只读这里 |
| `OPENFILM_LIBRARY` | `data\Projects` | 工程库 |
| `OPENFILM_SKILLS` | `data\Skills` | 只加载工作台自己的插件 |
| `OPENFILM_SAVED` | `data\Saved` | 素材收藏库 |
| `OPENFILM_EXPORTS` | `data\exports` | 默认导出目录 |
| `OPENFILM_TRASH_DIR` | `data\trash` | 工作台内删除进这里，不进系统回收站 |
| `OPENFILM_STUDIO_PORT` | `4797` 或自动选择 | Studio 端口（+1 页面、+2 插件页） |
| `OPENFILM_NO_BROWSER` / `OPENFILM_NO_STATS` / `OPENFILM_NO_UPDATE_CHECK` | `1` | 不让 Studio 自己开浏览器、不发匿名统计、不查更新 |

同时把 OpenFilm 自带的 `resources\runtime\ffmpeg`、`node` 放到 `PATH` 前面，并设置 `PLAYWRIGHT_BROWSERS_PATH` 与 `OPENFILM_NODE` 指向自带运行时（不下载任何东西）。
启动器只管理 `data\home\run.json` 里记录、且 `/api/health` 的 home 哈希与本工作台一致的 Studio；发现端口上是别的 Studio 时只报告、不操作。

## 5. 命令行（可选）

```powershell
# 也可以用 OpenFilm 自带的 node：
# "C:\Program Files\OpenFilm\resources\runtime\node\node.exe" src\launcher.mjs ...
node src\launcher.mjs start [--no-open] [--project <工程目录>]   # 启动并打开浏览器（--no-open 只启动，不弹浏览器）
node src\launcher.mjs stop                                      # 关闭工作台
node src\launcher.mjs status [--json]                           # 运行状态、端口、数据目录、插件状态
node src\launcher.mjs open [工程目录]                            # 重新打开工作台/某个工程
node src\launcher.mjs list [--json]                             # 列出工作台工程
node src\launcher.mjs doctor                                    # 环境检查
node src\launcher.mjs desktop [编号|工程名]                      # 交给桌面版打开（用户操作）
```

可选环境变量：`OPENFILM_WORKBENCH_DATA`（数据目录，默认 `<工作台>\data`）、`OPENFILM_WORKBENCH_PORT`（固定起始端口）、`OPENFILM_DIR`（OpenFilm 的 `openfilm` 包目录，默认 `C:\Program Files\OpenFilm\resources\app.asar.unpacked\node_modules\openfilm`）。

## 6. 测试

```powershell
npm test                              # 常规、目标核验、副本保存与交接保护
npm run test:desktop                  # 两个隔离 Studio，真实点击交接按钮
node --test tests/launcher.test.mjs    # 启动器 + 真实 Studio 集成（端口冲突/重复启动/停止，约 5 秒）
node tests/e2e.mjs                     # 真实 Studio + Chrome 端到端 42 项（含原生导出，约 1 分钟）
node tests/handoff.mjs                 # 跨环境工程交接 21 项（约 30 秒）
npm run test:gemini                   # MCP、OAuth、待审、应用和撤销回归
```

自动化测试使用独立临时目录和合成素材。TrailerVerify 测试只读复制指定样本，缺少样本时跳过。桌面交接测试使用第二个隔离 Studio。报告在 `docs\TEST-REPORT.md`，本机运行记录在 `tests\.tmp\`。真实 Gemini 网页验收记录见 `HANDOFF.md`。

## 7. 本机 MCP 原型

默认关闭。使用独立的 `node src/mcp-local.mjs --project <工程绝对路径>` 启动，只绑定 `data\Projects` 内的一个已登记工程。它提供摘要、主时间线和方案试运行。用 `node --test tests/mcp-local.test.mjs` 在合成工程上验证。账号入口、写入确认设计和已知边界见 `HANDOFF.md`。

### 7.1 Gemini 提交待审联调

需要真实 Gemini 网页调用时，使用 **`Gemini 联调助手.cmd`**，不要把日常 OpenFilm 工程暴露到公网。未勾选记住授权时，助手为合成工程启动临时 HTTPS 入口，默认 2 小时后关闭。Gemini 可以调用四项工具：读取工程摘要、读取时间线、预检方案和提交待审方案。提交只进入本机待审队列，服务端不会直接写工程。

在工作台的合成工程编辑器里检查操作明细后，点击 **确认并应用** 才会写入隔离工程。应用结果可点击 **撤销本次修改** 恢复。测试结束后点助手中的 **结束联调**，本轮临时授权会失效。该流程不上传本地素材，也不接管日常工程。

本机回归入口：

```powershell
node --test --test-concurrency=1 tests/editor-review.test.mjs tests/gemini-review-e2e.mjs
```

## 8. 目录

| 路径 | 内容 |
|---|---|
| `首次配置运行环境.cmd` / `首次配置运行环境.command` | Windows / macOS 一键安装 `oidc-provider`、校验官方 `ngrok` 并加密保存凭据 |
| `用 Gemini 剪辑工程.cmd` / `用 Gemini 剪辑工程.command` | 主入口（Windows & macOS）：工程选择、独立副本、关键帧/音频抽取、MCP 连接与自动直推桌面版 |
| `启动工作台.cmd`（`.command`）/ `停止工作台.cmd`（`.command`） | 常规离线剪贴板模式双击入口（Windows & macOS） |
| `src\platform-secrets.mjs` | 跨平台系统级凭据保护（Windows DPAPI & macOS 登录钥匙串 Keychain） |
| `src\city-cut.mjs` / `src\project-assistant.mjs` | 工程路径解析、孤儿副本接管、工作台流程与连接控制器 |
| `src\auto-apply.mjs` / `src\project-copy.mjs` | 副本完整性校验、原子落盘与直推 OpenFilm 桌面版独占管理 |
| `src\library-audio.mjs` | 桥接 OpenFilm 内置 5,792 种 CC0 音效与 1,239 首 CC0 配乐中英文检索及自动导入 |
| `src\keyframes.mjs` | 可调 1～36 最少/最多帧关键帧拼图与 5 种音频波形/MP3 提取器 |
| `src\config.mjs` / `src\launcher.mjs` / `src\studio.mjs` | 数据目录、隔离环境变量、运行时定位、路径保护与 Studio 生命周期 |
| `plugin\web-ai-bridge\` | `openfilm_plan` 核心协议编译器（原生转场、内置标题、`op: "page"` 代码动效） |
| `tests\` | 单元、协议、启动器、关键帧、自动直推与端到端回归测试 |
| `scripts\package.mjs` | 生成带 UTF-8 文件名与 Unix `0755` 可执行权限位的跨平台交付 ZIP（`../dist/openfilm-ai-workbench-0.3.2.zip`） |
| `docs\` | 2.0 协议事实索引、路线图、测试报告与提示词模板 |
| `HANDOFF.md` | 开发与验收里程碑记录 |
