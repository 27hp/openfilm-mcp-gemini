# 测试报告

测试日期：2026-12-19（最终回归）
环境：Windows，OpenFilm 0.5.7（`C:\Program Files\OpenFilm`），随附 Node v24.22.3 / ffmpeg / Playwright Chromium；测试机同时运行着日常 OpenFilm 桌面版（Studio 在 4747，`app:true`），工作台全程使用独立数据目录与 4797/5200 端口，未触碰它。
原始结果：`docs/e2e-results.json`（42 项）、`docs/handoff-results.json`（21 项）；截图：`docs/images/e2e-final.png`。

## 结果总览

| 层级 | 命令 | 结果 | 说明 |
|---|---|---|---|
| 单元（工作台 + 插件核心） | `node --test tests/workbench.test.mjs tests/core.test.mjs tests/bridge.test.mjs tests/examples.test.mjs` | **30/30 通过** | 工作台 9 项（环境隔离/路径保护/端口/插件同步与授权/冲突不误杀/浏览器打开器回退）+ Opus 插件核心 21 项（直接调用已安装 OpenFilm 的原生 `ops.mjs` / `film-doc.mjs`） |
| 启动器集成（真实 Studio） | `node --test tests/launcher.test.mjs` | **1/1 通过** | 占用 4797–4799 后自动改用 5100 段且不碰占用者；重复启动不产生第二个进程；status/list/doctor；停止；端口释放后回到 4797 |
| 端到端（真实 Studio + Chrome） | `node tests/e2e.mjs` | **42/42 通过** | 见下表；含原生视频导出与隔离核对 |
| 跨环境工程交接 | `node tests/handoff.mjs` | **21/21 通过** | 见“工程交接”一节 |
| Windows 双击入口 | `cmd /c 启动工作台.cmd --no-open` / `停止工作台.cmd` | 通过 | 批处理定位随附 node 并调用启动器；中文输出正常 |

“Gemini”在测试中仍由脚本扮演：读取按钮复制出的快照，按规范写出方案，并包装成聊天回复格式（代码块前后带文字）。**没有调用真实 Gemini。**

## 端到端 42 项覆盖

| 验收项 | 覆盖与结果 |
|---|---|
| 首次启动 / 数据落点 | 启动器用随附 Node 启动 Studio（0.5.7），`/api/health` 的 home 哈希等于工作台 `data\home`；`run.json`、`prefs.json`、插件均在 `data\` 内；固定端口 4797 |
| 工作台专用插件 | 插件被复制到 `data\Skills\web-ai-bridge`；`data\home\prefs.json` 含 `pluginRuns:["local/web-ai-bridge"]`；剪辑界面顶栏出现两个按钮（无需手动点“允许运行”） |
| 工程与素材 | 工程经原生接口登记并写入 `.openfilm\id`；4 个素材（2 视频、1 音乐、1 图片）被真实探测出时长/分辨率/帧率；复制内容不含绝对路径 |
| 首次批量剪辑 | 一次方案插入 2 镜头 + 标题（新轨道）+ 音乐，共 4 片段 3 轨道；`film.html` 与编辑器 Cut 状态一致 |
| 增量修改 | 第二轮复制得到新 rev；分割、变速（2×）、音量（0.25 / 静音→`muted`）、移动均按预期写入 |
| 重复提交 | 同一方案再次提交弹出“已经应用过了”，含“撤销上次 AI 修改”入口；取消后文件字节不变 |
| 非法指令拒绝 | 不存在的素材、导致重叠的变速、语法错误的 JSON 均被拒绝并给出中文原因；`film.html` 不变 |
| 清空重来 + 撤销 | `clear` + 重剪分两步写入成功；结果窗口“撤销本次修改”完整恢复 |
| 手动修改后的版本冲突 | 复制后经 `filmOf` 改 `b1` 音量；旧 rev 方案弹出“时间线在复制之后有变化”，确认后应用且保留手动改动 |
| 关闭 / 重启 / 重开工程 | `停止工作台` 后健康检查无响应、`run.json` 移除；再次启动为新进程且仍用 4797；编辑器显示与磁盘一致的片段；`film.html` 字节不变 |
| 重启后的撤销 | 空剪贴板弹出粘贴框并带“撤销上次 AI 修改”；点击后恢复到最后一次应用前（手动改动仍保留） |
| 原生导出 | `POST /api/plugins/film/projects/<id>/exports`（video, shortEdge 360）完成；产物 `data\exports\e2e-cut 360p.mp4`（790,413 字节） |
| 隔离核对 | 测试前后日常 `%USERPROFILE%\.openfilm` 与 `Videos\OpenFilm\Skills\web-ai-bridge` 的 mtime 完全不变；工作台状态全部在 `data\` |

## 工程交接 21 项覆盖

1. 工作台 A：用原生 CLI `openfilm open <工程目录>` 登记工程；在编辑器里通过插件完成一次首剪（2 镜头 + 音乐，3 片段）。
2. 关闭工作台 A。启动**另一个 OpenFilm 环境 B**（独立 `OPENFILM_HOME` / 工程库 / 端口 5200，模拟日常环境；未装工作台插件），用同一条原生 `openfilm open <工程目录>` 打开同一个工程文件夹：
   - 退出码 0；工程 id 不变；`film.html` 字节完全一致；B 只是把外部文件夹登记进自己的 `studio.json`，**没有复制进 B 的工程库**；
   - B 的编辑器显示相同时间线 `[["a1","b1"],["bgm"]]`；重新探测到的素材时长一致（5s / 6s / 20s）。
3. 在 B 里继续编辑并保存（改两个音量 + 原生 split 拆出 `b2`），确认写入 `film.html`；停止 B。
4. 重新启动工作台 A：编辑器显示 `[["a1","b1","b2"],["bgm"]]`，`film.html` 带上 B 的修改；再次“复制工程给 AI”快照包含 4 个片段与新 rev。

结论：文件夹式工程 + 工程内相对素材引用可以跨环境原生打开、继续编辑、再回到工作台；真实桌面版 Electron 窗口内的最终交接由用户亲自验证（步骤见 README 第 3 节）。

## 人工测试发现并修复的问题

- **双击 `启动工作台.cmd` 后浏览器没有自动弹出**（2026-12-19 23:33 反馈）：Studio 实际已启动成功（4797、插件已授权），但 Studio 自带的 `rundll32 url.dll,FileProtocolHandler` 打开浏览器在本机无效果。已改为由启动器自己打开浏览器：`explorer.exe <url>`（ShellExecute，URL 作为单个参数传递，`&` 不会被 shell 解析），仅在 spawn 失败时才依次回退到 `cmd /c start` 与已知浏览器可执行文件（`src\browser.mjs`）。已实测 `explorer.exe` 能把 URL 交给默认浏览器 Chrome，且 `launcher.mjs open` 能打开工作台页面（Chrome 窗口标题变为 `OpenFilm Studio - Google Chrome`）。新增单元测试覆盖“explorer 成功不重复启动、失败才回退、URL 不被拆分”。

## 已实现 / 已测试 / 待人工验证

**已实现并自动化验证**
- 独立启动/停止/状态/端口冲突/重复启动/锁；隔离环境变量与路径保护；插件同步与授权。
- 原生界面新建项目（额外用 Playwright 探测过：点击「新建项目」会在 `data\Projects` 创建“未命名”并进入编辑器，两个按钮在空工程也显示）。
- 复制快照、JSON 解析与容错、白名单校验、模拟试运行、原生批量写入、增量、重复检测、版本冲突、锁定轨道、撤销与失败恢复（后几项由 Opus 单元/端到端测试覆盖，本轮回归通过）。
- 关闭重启后时间线恢复与撤销；原生视频导出；跨环境工程交接。

**待你人工验证（自动化不覆盖）**
1. 双击 `启动工作台.cmd` 后默认浏览器是否自动弹出原生界面（本机通过 Studio 的 `rundll32` 打开默认浏览器）。
2. 真实 Chrome 下第一次点“复制工程给 AI / 应用 AI 剪辑方案”的剪贴板权限提示与体验（拒绝时应有手动复制/粘贴框回退）。
3. 真实 Gemini 往返：输出格式、长方案是否截断、创作质量。
4. 真实 OpenFilm 桌面版窗口内用 `在桌面版打开工程.cmd`（或 文件 → 打开工程…）打开工作台工程，播放/继续编辑/保存。
5. 真实鼠标拖拽导入本地素材、手动拖动时间线、原生导出对话框。

**未验证 / 不在第一版范围**
- macOS / Linux；非默认安装路径（可用 `OPENFILM_DIR` 覆盖）；OpenFilm 其他版本（按 0.5.7 开发与验证）。
- MCP、ACP、Chrome 扩展、Gemini 网页自动操作、自动上传素材、模型 API。
- 工作台与日常桌面版对同一工程的实时双向同步。
