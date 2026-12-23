# Gemini Local Harness 与 OpenFilm Desktop

## 已验证的边界

Gemini Local Harness 可以通过本地 stdio 启动 OpenFilm 0.5.8 自带的 MCP。当前桌面 MCP 返回 7 个原生工具：

`film_look`、`film_render`、`cut_add`、`media_get`、`canvas_read`、`canvas_apply`、`canvas_add`。

这条链路不需要 ngrok、OAuth、密码或 Authtoken。它也不会自动得到工作台的 `get_project_summary`、`get_timeline`、`validate_plan`、`submit_plan`，因为那四个工具属于工作台的工程 MCP。

## 最小只读验证

在 OpenFilm 工程目录上运行：

```powershell
node scripts/ofc.mjs tools --project "C:\path\to\OpenFilmProject"
node scripts/ofc.mjs call --project "C:\path\to\OpenFilmProject" --tool film_look --args '{"target":["0"]}'
```

脚本只启动 OpenFilm 自带的 `openfilm.mjs mcp`，然后通过 stdio 完成 `initialize`、`tools/list` 和 `tools/call`。工程目录必须由用户明确提供，脚本不会读取或保存凭据。

## Harness 注册方式

如果桌面版 Harness 的配置允许增加 stdio MCP，可以注册 OpenFilm 官方命令：

```json
{
  "command": "C:\\Program Files\\OpenFilm\\resources\\runtime\\node\\node.exe",
  "args": [
    "C:\\Program Files\\OpenFilm\\resources\\app.asar.unpacked\\node_modules\\openfilm\\bin\\openfilm.mjs",
    "mcp"
  ]
}
```

项目切换仍需由用户选择工程工作目录。不要把用户的 OAuth、ngrok Authtoken 或密码写进 Harness 配置。

## 后续路线

先用原生 `film_look` 和 `film_render` 验证 Gemini Desktop 能读图和渲染。只有确认桌面客户端能稳定使用 stdio 工具后，再评估是否需要把工作台的工程 MCP 以受保护的本机转发方式接入。不要把两套工具协议混成同一套能力。
