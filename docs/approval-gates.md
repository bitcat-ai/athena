# Athena 的 Codex 权限与确认入口

2026-12-22 · 本机桌面任务 · Codex CLI 0.179.0

在「设置 → 本机 Agent → Codex 权限」选择模式。选择保存在 Athena 的用户设置中，作用于本机 Codex 对话，重启后保留。切换需要等当前任务结束或停止。已发出的请求不会自动批准、重放或标为成功。Athena 不改写 Codex 的全局配置。

## 截图中的「运行浏览器脚本」

旧版把普通 Codex 对话固定为 `untrusted` 和 `read-only`，网页运行时还对每次脚本单独发卡。即便在隔离的 Codex 配置中指定 `never`，本地门店表格换行仍收到一次 `browser-script` 请求。

新版从 [Codex 会话](../src/main/agents.ts) 读取实际审批、沙箱与审核方，由[权限规则](../src/shared/codex-approval.ts)决定 Athena 是否另发卡。[Codex 的审批和沙箱](https://learn.chatgpt.com/docs/agent-approvals-security)分别决定是否请求批准以及执行环境能做什么。下表是 Athena 对宿主工具的映射。

| 模式与实际权限 | 当前标签的页面脚本 | 跨页脚本、上传、已连接 MCP 写入、仓库登记与测试分支推送 |
| --- | --- | --- |
| 跟随，`never` + `dangerFullAccess` | 直接执行 | 直接执行 |
| 跟随，`on-request` + `dangerFullAccess` 且由用户审核 | 直接执行 | 询问 |
| 跟随，`never` + `workspaceWrite` 或 `readOnly` | 直接执行 | 询问 |
| 跟随，其他策略或权限未知 | 询问 | 询问 |
| 严格确认，`untrusted` + `readOnly` | 询问 | 询问 |
| Bypass，核实为 `never` + `dangerFullAccess` | 直接执行 | 直接执行 |

- 当前标签脚本指 `web_evaluate_in_page`，由宿主核对目标是否为活动标签。页面脚本能以当前登录身份发起网站请求，可能改变真实业务数据。跨页脚本 `web_run` 还可使用文件传输接口。只在可信环境开启完全访问。
- 跟随模式不覆盖新线程的本机默认值。恢复旧线程前用相同工作目录的临时线程读取默认值，恢复时重设并核对权限，防止退出 Bypass 后继续使用旧权限。临时线程不发模型请求。对话进行中按当前线程的 `thread/settings/updated` 刷新。协议见 [Codex App Server](https://learn.chatgpt.com/docs/app-server)。
- Bypass 被受管策略拒绝时停止连接。若 Codex 仍明确发出原生审批，交给用户决定。工具权限不能替用户提供答案。新模式均不触发旧版的自动收尾。
- 未设置过免确认时默认跟随。旧版明确关闭时保留严格确认，旧版明确开启时保留旧模式，直到用户改选。其他 CLI 的免确认开关不能为 Codex 新开启旧版自动批准。

## 其他门禁

| 入口 | 实际检查与处理 |
| --- | --- |
| [本机任务](../src/main/main.ts) | 区分本机、飞书和外部调用。只有当前本机可执行任务能使用所选权限。停止、取消、只读、录制分析和语音提问不会继承 Bypass。原生提问、人工协助、带做和未知请求不在免卡清单。 |
| [网页运行时](../src/main/web-runtime.ts) 与 [执行状态](../src/main/web-execution.ts) | 观察、点击、填写和可撤销预览本就不弹脚本卡。用户操作会使旧引用失效。已派发但结果未知的动作先重新观察并核对，避免重复提交。上传前仍检查目标页面。 |
| [网站验证与共享](browser-interaction-protocol.md) | 登录补充信息绑定原任务和网站。网站人机验证、设备确认和本人操作保留交接。共享参与者身份、控制权、页面代次和人工接管独立检查。 |
| [本机 MCP](../src/main/local-mcp.ts) | 服务需已连接。明确只读且未标记破坏性的工具直接读取，其他调用按表处理。只有需要展示确认卡时才检查参数能否完整展示。切换模式保留连接和写入结果未知的记录。 |
| [外部接入](../src/main/athena-mcp-endpoint.ts) | 连接审批、令牌、访问级别、线程归属与撤销仍有效。外部客户端的 full 不等于本机 Codex 的 Bypass。飞书配对与本机 MCP 服务启用也独立生效。 |
| [仓库](../src/main/repository-service.ts) | 确认卡覆盖登记映射及推送测试分支。仓库地址、组件目录、基线、提交校验与推送结果核对照常执行。切换权限本身不会提交代码。 |
| [业务交付](../src/main/delivery-flow.ts) | 页面预览、需求记录、方案和源码交付分开。知识包要求的用户回复、方案覆盖的组件和生效检查仍有效。宿主检查回复轮次，模型仍需理解用户是否同意。 |
| [录制带做](../src/main/recording-practice.ts) 与 [首屏预览](../src/main/page-preview.ts) | 录制分析仅用选定证据，练习时由用户完成实际步骤。快速首屏预览拒绝额外权限。 |
| [独立沙箱](../packages/athena-sandbox/athena-sandbox.mjs) 与 [其他 CLI](mainstream-cli-support.md) | 独立沙箱由自身配置控制，其他 CLI 保留各自适配器的边界。安装、登录、系统权限、工作目录选择及向 CLI 写入配置仍由各自入口处理。 |

这些检查约束对应的宿主工具。完全访问的本机命令有独立的文件和网络能力，宿主工具检查无法隔离任意命令。旧对话首次遇到工具定义变化时沿用已有升级机制，通过已保存的可见历史衔接，底层线程 ID 可能变化。

## 验证

- [权限矩阵](../tests/codex-approval.test.ts)、[CLI 会话](../tests/agents.test.ts)、[网页执行](../tests/web-runtime.test.ts)、[MCP](../tests/local-mcp.test.ts) 和 [仓库](../tests/repository-service.test.ts) 覆盖权限组合、旧线程恢复、拒绝、停止、超长参数和结果未知。
- 在隔离的 Electron 数据目录里，用真实 Codex CLI 与本地模拟模型响应操作本地表格。每次核对弹卡数量、首行文本和线程 ID。分别从完全访问和工作区写入切换到严格确认、Bypass，再切回跟随。
- 外部服务、真实业务提交、外部仓库推送与远端模型自主决策不在上述实测范围内。
