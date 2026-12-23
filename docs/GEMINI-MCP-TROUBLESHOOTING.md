# Gemini 网页版自定义 MCP 接入踩坑记录

2026-12-20 · Windows / Chrome · OpenFilm AI 工作台

本次排查确认了两个入口。**要填写服务器地址，优先从 [Connected apps](https://gemini.google.com/apps) 进入。** 要检查工具和调用日志，再打开 [Developer Mode](https://gemini.google.com/devmode)。本次测试止于打开配置表单，未创建连接器、授权应用或验证远程调用。

## 快速排查

| 现象 | 本次有效的做法 |
| --- | --- |
| 打开 `/devmode` 回到 `/app`，设置菜单没有 Developer Mode | 检查 Google 账号首选语言。本次从简体中文改成 English (United States) 后，开发者面板出现。 |
| 在 Settings 中找不到 Connected apps | 从左侧 **Customize → Connected apps** 进入，或直接访问 [应用页](https://gemini.google.com/apps)。 |
| Developer Mode 里点 **+ Create new** 又回到首页 | 改用 **Connected apps → + Customize**。这条路径成功打开了服务器配置表单。 |
| 聊天框旁显示 MCP Server is unavailable | 先确认提示来自哪个组件。本次提示来自 MCP SuperAssistant 扩展，不能据此判断官方入口是否可用。 |

## 两次跳转发生在不同步骤

### 打开开发者模式时跳回首页

排查时，访问 `/devmode` 的初始请求返回 HTTP 200，随后页面地址变成 `/app`。当时页面语言为 `zh-CN`。在同一账号下，按下列步骤更改语言后可以进入开发者模式。

1. 在 [Google 账号语言设置](https://myaccount.google.com/language) 中编辑首选语言。
2. 输入 `English`，在候选列表选中 **English**，再选择 **United States** 并保存。仅在输入框填入完整名称时，保存按钮可能保持灰色。
3. 重新打开 [Developer Mode](https://gemini.google.com/devmode)，或从 **Settings → Developer Mode** 进入。
4. 检查是否出现 **Choose an app** 及右侧开发者面板。本次可见 Event log、Tool schemas、Environment 和 Authentication。

更改账号首选语言可能影响其他 Google 服务，可在同一页面改回。以上是单个账号的排查结果，不能保证改语言即可开通。若仍无入口，请核对 [Google 的自定义应用使用条件](https://support.google.com/gemini/answer/17209137)。

### 已进入开发者模式，点击新建后又跳回首页

语言更改后，**Choose an app → + Create new** 仍曾跳回 `/app`，没有弹出表单。触发原因尚未确认。以下路径在此次测试中可以打开表单，中文界面下也能找到对应按钮。

1. 打开 [Gemini 应用页](https://gemini.google.com/apps)。本次页面最终地址为 `/customize/connectors`。
2. 选择 **Customize → Connected apps → + Customize**，中文界面对应 **自定义 → 关联应用 → + 自定义**。
3. 确认看到 **Connect to MCP server**。只检查入口时可直接点 **Cancel**。

## 表单字段与验证边界

| 字段 | 本次观察 |
| --- | --- |
| MCP server URL | 要求以 `https://` 开头。留空时 **Next** 不可用。 |
| Client ID / Client secret | 位于 **Other settings → Show more** 下。是否需要填写取决于服务端的认证配置。 |

本次没有输入真实地址或凭据，没有部署隧道，也没有安装 GemLatch。后续仍需分别验证服务器连接、工具发现、只读查询和剪辑确认流程。公开问题报告时请隐藏账号信息、OAuth 密钥和包含访问令牌的完整网址。

## 参考资料

- [Google 自定义应用帮助](https://support.google.com/gemini/answer/17209137)
- [Gemini Apps Developer Mode 使用指南](https://developers.google.com/connected-apps/mcp/dev-mode/usage)
- [GemLatch 安装与排错说明](https://github.com/DicSeek/gemlatch/blob/main/docs/setup.md)
