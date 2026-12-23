# 梭 · Suo

**以行为树为核心架构、支持递归自进化（RSI）的本地 Meta-Harness。**

[架构与设计](docs/spec.md) · [项目、对话与执行模型](docs/model.md) · [QQ 机器人](docs/qq.md) · [开发与验证](docs/verification.md)

![梭的行为树编辑器](docs/screenshots/suo-tree.png)

---

## 核心架构

### 1. 行为树架构：Agent 只是树上的一个 Action 叶子节点

梭的整个运行系统是一棵全局可见、可编辑的**行为树**。所有进入系统的事件——用户消息、时钟心跳、日程到期、信息源更新、后台任务完成——统一从根节点流经行为树：

- **确定性逻辑先于模型调用**：权限审批、上下文装配、规则匹配、通知投递与程序技能都在树上显式编排，需要时才落到 Agent 叶子节点。
- **按节点编排执行**：行为树上的每一个 Agent 节点都可以独立指定后端、模型与推理强度，不同场景各用最合适的能力。
- **可视化与可验证**：支持全画布力导向 / 树形布局、事件仿真回放、历史版本回滚与分支分享导入。

### 2. Meta-Harness：下层执行引擎完全由你决定

梭本身是上层的 **Meta-Harness**，负责行为树调度、长期记忆、技能库、MCP 连接、日程/订阅/邮件以及多端统一会话（Web / CLI / QQ）；下层的实际执行层可以随时替换为任何你喜欢的工具：

- **任意支持 ACP 的 Harness**：自动发现并接入本机已安装的 Claude Code、Codex、Gemini CLI、Antigravity 以及任意 `*-acp` 适配器，直接复用它们的原生工具与订阅。
- **直连模型与 Coding Plan 订阅**：内置 Pi 执行引擎，支持 OpenAI、Anthropic、Google、DeepSeek、OpenCode Go、OpenRouter 及自定义 OpenAI / Anthropic 兼容接口。
- **同一对话无缝切换**：在任意时刻切换底层助手、模型或推理强度，上层的聊天历史、记忆、技能与 MCP 授权保持连贯。

### 3. RSI（递归自进化）：由 Agent 反向演进系统自身

在行为树之上，梭内置了一套可控的 **RSI（Recursive Self-Improvement，递归自进化）** 闭环——用行为树调度 Agent，再由 Agent 在运行中不断改进这棵行为树与自身能力：

- **空闲自省与沉淀**：系统在空闲时段自动触发「静默复盘 → 经验整理 → 提炼规则」，从真实对话与执行结果中提炼长期记忆、可复用技能与自动化规则。
- **技能固化为确定性节点**：反复验证有效的做法会被封装为可测试的程序技能，并进一步提炼为行为树节点，把原本昂贵、不稳定的模型推理沉淀为稳定、低成本的确定性执行。
- **受控自我演化**：助手可直接提案修改行为树结构与参数，配合事件仿真、Git 级版本历史、回滚机制以及用户审批边界，让系统越用越顺手且始终处于你的掌控之中。

---

## 快速开始

环境要求：**Node.js 24+**、npm、Git。Windows 本机命令使用 PowerShell，macOS、Linux 和 WSL2 使用 Bash。

默认以当前用户权限运行本机命令，隔离副本用于分开代码改动。需要限制命令的文件和网络访问时，可在 Linux 上[启用命令沙箱](docs/model.md#命令执行策略)。

```bash
npm install -g github:overfit-lab/suo
suo start
```

打开 [http://127.0.0.1:4317/](http://127.0.0.1:4317/) 即可使用。首次进入可在「设置 → 助手 / 模型服务」中选择本机 ACP Harness 或配置模型服务密钥。

源码安装（本地开发）：

```bash
git clone https://github.com/overfit-lab/suo.git && cd suo
npm ci && npm run build && npm link
suo start
```

```bash
suo                              # 进入终端交互模式（共享主对话）
suo '明早 9 点提醒我看报价'       # 发送单条消息
suo /task list                   # 查看任务
suo status                       # 查看服务状态
suo stop                         # 停止后台服务
suo --help                       # 查看完整命令帮助
```

---

## 上层能力

- **技能与记忆**：支持标准 `SKILL.md`（工作区 `.agents/skills/`、`~/.suo/skills/`、`~/.agents/skills/`）、沙箱程序技能与长期记忆。
- **MCP 生态**：统一托管 Streamable HTTP 与 Stdio MCP 服务，支持自定义请求头、OAuth 2.1 + PKCE 授权与工具级放行，所有下层助手共享同一套连接。
- **主动运转**：支持定时提醒与触发 Agent 的日程任务、RSS / 网页更新订阅、IMAP / SMTP 邮件收发、后台并行任务与统一收件箱。
- **本地优先与安全**：数据保存在本机 `~/.suo`（`SUO_HOME` 可配），提供四档权限模式（`Plan` / `Ask` / `Auto` / `Full Access`）和 AES-256-GCM 加密备份。

```bash
# 停止服务后加密导出与恢复
npm stop
SUO_BACKUP_PASSWORD='你的口令（至少12位）' npm run backup -- export "$HOME/suo-backup.suo"
SUO_BACKUP_PASSWORD='你的口令（至少12位）' npm run backup -- restore "$HOME/suo-backup.suo" "$HOME/suo-restored"
```

---

## 开发与文档

```bash
npm run dev           # 开发模式（服务端 + Vite 热更新）
npm run check         # 类型检查 + 单元测试 + 生产构建
npm run test:browser  # 浏览器端到端测试（需安装 Playwright Chromium）
```

- [产品与架构设计](docs/spec.md)
- [项目、对话与执行模型](docs/model.md)
- [QQ 机器人接入](docs/qq.md)
- [开发与验证指南](docs/verification.md)
