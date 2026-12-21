# 梭 · Suo

**常驻本机的个人 AI 助手，用可视化行为树编排你的日常自动化与多助手协作。**

[架构与设计](docs/spec.md) · [QQ 机器人](docs/qq.md) · [开发与验证](docs/verification.md)

![梭的行为树编辑器](docs/screenshots/suo-tree.png)

---

## 为什么是梭

- **可视化行为树**：把「收到消息、日程到期、订阅更新、任务完成」后的处理逻辑编排为一棵全局行为树。支持力导向 / 树形布局、节点仿真回放、历史版本回滚与分享导入；你和助手都可以共同维护它。
- **多助手无缝协作**：内置主流模型服务直连（OpenAI、Anthropic、Google、DeepSeek、OpenRouter 及自定义接口），并自动发现本机 ACP 助手（Claude Code、Codex、Gemini CLI、Antigravity 等）。在同一对话中随时切换助手、模型与推理强度，历史记录与记忆连贯衔接。
- **常驻本机，主动运转**：自带日程与定时任务、订阅监控（RSS / Atom / JSON Feed / 网页变化）、邮件收发（IMAP / SMTP）、后台并行任务与统一收件箱。Web 界面、命令行终端和 QQ 共享同一个主对话。
- **记忆、技能与 MCP 生态**：
  - 沉淀长期记忆与可复用技能，支持标准 `SKILL.md`（工作区 `.agents/skills/`、`~/.suo/skills/`、`~/.agents/skills/`）以及空闲时自动复盘提炼的技能。
  - 原生支持 MCP（Streamable HTTP 与本地 Stdio、自定义请求头、OAuth 2.1 + PKCE 授权、按工具逐项放行）。
- **本地优先，边界清晰**：所有数据保存在本机 `~/.suo`，提供四档权限模式（`Plan` / `Ask` / `Auto` / `Full Access`）和 AES-256-GCM 加密备份。

---

## 快速开始

环境要求：**Node.js 24+**、npm、Git（推荐 Linux、macOS 或 WSL2）。

```bash
npm ci
npm start
```

启动后在浏览器打开 [http://127.0.0.1:4317/](http://127.0.0.1:4317/) 即可开始使用。首次进入可在「设置 → 助手 / 模型服务」中选择本机助手或配置 API Key。

### 命令行入口

```bash
npm run suo                              # 进入交互式终端（共享主对话）
npm run suo -- '明早 9 点提醒我看报价'    # 发送单条消息
npm run suo -- /task list                # 查看任务列表
npm run suo -- --help                    # 查看完整命令帮助
npm stop                                 # 停止后台服务
```

---

## 核心功能

| 模块 | 说明 |
| --- | --- |
| **对话与项目** | 支持主对话、项目对话、消息分支与回退、实时进度与用量统计；本地对话支持直接读写本机文件，SSH 项目支持远程工作区 |
| **行为树** | 统一编排权限审批、上下文装配、事件分发、定时任务与自主学习；支持为单个节点指定助手、模型与推理强度 |
| **任务与日程** | 支持后台并行委派任务、一次性约定与周期日程；日程可区分「提醒」与「交由助手执行的任务」 |
| **收件箱与信息源** | 集中处理通知与审批；内置 RSS / 网页监控订阅与 IMAP / SMTP 邮件收发 |
| **记忆与技能** | 支持长期记忆管理、自动复盘学习、程序技能沙箱执行与标准 `SKILL.md` 目录加载 |
| **MCP 与联网** | 可视化管理 HTTP / Stdio MCP 服务（含 OAuth 登录）；内置多引擎网页搜索、正文抓取与 Playwright 浏览 |

---

## 数据与备份

默认数据目录为 `~/.suo`（可通过 `SUO_HOME` 自定义），默认监听 `127.0.0.1:4317`（可通过 `SUO_PORT` 修改）。凭据文件 `credentials.json` 仅保存在本机并设置 `0600` 权限。

停止服务后可执行加密导出与恢复：

```bash
npm stop
SUO_BACKUP_PASSWORD='你的口令（至少12位）' npm run backup -- export "$HOME/suo-backup.suo"
SUO_BACKUP_PASSWORD='你的口令（至少12位）' npm run backup -- restore "$HOME/suo-backup.suo" "$HOME/suo-restored"
```

---

## 开发与验证

```bash
npm run dev           # 启动开发模式（服务端 + Vite 热更新）
npm run check         # 类型检查 + 单元测试 + 生产构建
npm run test:browser  # 运行浏览器端到端测试（需先安装 Playwright Chromium）
```

更多架构细节与接入说明请参阅：
- [产品与架构设计](docs/spec.md)
- [QQ 机器人接入指南](docs/qq.md)
- [开发与验证指南](docs/verification.md)
