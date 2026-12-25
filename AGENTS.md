# OpenFilm AI 剪辑工作台 (v0.4.0)

- 首次部署运行 `npm run onboard`。仅自检运行 `npm run onboard -- --check-only`。
- 日常剪辑唯一入口为 `src/city-cut.mjs`（桌面启动器为 `OpenFilmCut.cmd` / `OpenFilmCut.command`），采用零拷贝原地直连真实工程并由 OpenFilm 桌面版自动版本历史保护。部署和日常剪辑均不启动内部合成测试台 `src/gemini-assistant.mjs`。
- 严禁在对话中索要或读取 ngrok Authtoken 或 Google 账号密码。
- 本地免隧道 stdio MCP 挂载命令为 `node scripts/ofc.mjs mcp --project <目录>`。
