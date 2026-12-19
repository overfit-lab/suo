# 验证梭

使用 Node.js 24 或更高版本。运行 `npm ci` 后执行 `npm run check`，依次完成类型检查、Node 测试和 Web 生产构建。安装 Playwright Chromium 和系统运行库后运行 `npm run test:browser`。浏览器测试读取最新的生产构建。

| 场景 | 验证入口 |
| --- | --- |
| 根分支创建、移动、作用域、执行顺序、助手中断与重启 | [根分支测试](../tests/root-branches.test.ts) |
| 行为树布局、平移和缩放、折叠、搜索、拖放、仿真、分享与导入预览 | [布局和节点操作](../tests/interactions.test.ts)、[桌面和手机操作](../tests/canvasFlows.ts) |
| 删除规则、保留历史、版本冲突、助手删除审批 | [删除测试](../tests/tree-removal.test.ts)、[网页操作](../tests/treeFlows.ts) |
| 多入口行为分发、规则权限、消息排队、幂等、回放与重启 | [分发测试](../tests/dispatch.test.ts) |
| 连续追问、话题范围、重启后的操作回执、记忆撤回、工具授权、附件分页和后台交付 | [模型请求测试](../tests/continuity.test.ts) |
| 自动摘要、溢出恢复、追加指令、任务交付、重复行为和用量详情 | [长任务测试](../tests/compaction.test.ts)、[手机端聊天](../tests/chatFlows.ts) |
| 主对话直接执行、跨项目查阅、项目对话交办、权限和撤销 | [项目对话测试](../tests/project-conversations.test.ts) |
| 后台执行期间继续聊天、补充要求、取消、同批汇报和重启 | [任务协调](../tests/coordination.test.ts)、[命令行](../tests/cli.test.ts)、[聊天内审批](../tests/approvalFlows.ts) |
| 可选运行额度、缓存统计、手动停止与长任务 | [运行额度测试](../tests/budget.test.ts)、[直连模型](../tests/integrations.test.ts)、[批量工具调用](../tests/execution.test.ts) |
| 记忆作用域、手动编辑、检索、归档、遗忘、引用和重启恢复 | [记忆测试](../tests/memory.test.ts) |
| 直连模型补充指令、工具循环与外部连接授权 | [集成测试](../tests/integrations.test.ts) |
| 助手协议、系统提示词协商、模型选择、原生审批 | [协议测试](../tests/protocols.test.ts) |
| 跨助手续聊、重启、增量同步、历史回放、回退和会话损坏 | [会话测试](../tests/sessions.test.ts) |
| 目录审批、临时访问、项目绑定、任务隔离和授权撤销 | [目录权限测试](../tests/workspace-access.test.ts)、[聊天内审批](../tests/approvalFlows.ts)、[命令行](../tests/cli.test.ts) |
| 权限模式、组合命令、副作用、跨项目写入和任务授权 | [权限测试](../tests/permissions.test.ts) |
| 备份恢复与重新授权 | [备份测试](../tests/backup.test.ts) |
| 可视化行为树、记忆管理、文件、聊天和移动端 | [浏览器流程](../tests/browser.ts) |

记忆文件互读验证使用 The Harness `363b04bc` 生成四种范围的 Markdown 条目。由梭修改正文后，再用上游解析器核对文件名、正文、范围和来源。仓库内的回归用例使用固定样本，可独立运行。

测试使用独立的临时数据目录。模型集成通过本地模拟响应验证协议与状态变化。上线前应在目标环境验证真实供应商的用量与定价、外部助手的原生权限、沙盒隔离、跨时区日程和长时间运行。用 `npm run benchmark` 可在本机检查常用操作的耗时。
