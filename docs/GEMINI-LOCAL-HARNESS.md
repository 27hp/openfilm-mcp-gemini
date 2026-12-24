# Gemini Local Harness 与 OpenFilm Desktop

通过本地 stdio MCP 操作 OpenFilm 0.5.7 / 0.5.8 工程。

```sh
node scripts/ofc.mjs mcp --project <目录>
```

在 Harness 中注册以下命令，替换工作台脚本与工程目录。脚本为指定工程建立独立副本，通过标准输入输出提供 MCP，无需公网隧道。

```json
{
  "command": "node",
  "args": ["D:/workbench/scripts/ofc.mjs", "mcp", "--project", "D:/Projects/My Film"]
}
```
