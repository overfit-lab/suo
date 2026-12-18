import type { ProgressUpdate } from "./progress.ts";
import { resultLimit } from "../tools/pages.ts";
import { defaultPermission, permissions } from "../contracts/permissions.ts";
import { webPolicy } from "../tools/web.ts";
import { RunWindow } from "./window.ts";
import type { TurnContext } from "../context/assembly.ts";
import { systemPrompt, externalTurn } from "./prompt.ts";
import { summarizer } from "./summary.ts";
import { Providers } from "./providers.ts";
import type { Store } from "../storage/index.ts";
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import {
  configure,
  type Controls,
  type Selection,
  type Session,
} from "./options.ts";
import { discoverAdapters } from "./discovery.ts";
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";
import { ensure, uid, Problem } from "../storage/index.ts";
import type { Tools } from "../tools/index.ts";
import type { Budget } from "../core/budget.ts";
export interface Request {
  budget?: Budget;
  saveHistory?: (last: string, summary: string) => void;
  onSteer?: (steer: (text: string, consumed: () => void) => void) => void;
  selection?: Selection;
  allowWeb?: boolean;
  runId: string;
  backend: string;
  input: string;
  context: TurnContext;
  signal: AbortSignal;
  delta: (text: string) => void;
  progress?: (event: ProgressUpdate) => void;
  tools: Tools;
  permission: (title: string, details: unknown) => Promise<boolean>;
}
export class Runtimes extends Providers {
  home: string;
  url = "";
  bridges = new Map<string, Tools>();
  adapters = discoverAdapters();
  private scanned = Date.now();
  constructor(home: string, store?: Store) {
    super(home, store);
    this.home = home;
  }
  installed(refresh = false) {
    if (refresh || Date.now() - this.scanned > 30000) {
      this.adapters = discoverAdapters();
      this.scanned = Date.now();
    }
    return Object.keys(this.adapters).sort();
  }
  workerBackends() {
    const trusted = new Set(
      process.env.SUO_TRUSTED_WORKERS?.split(",").map((name) => name.trim()),
    );
    return this.installed().filter((name) => trusted.has(name));
  }
  async options(backend: string, model?: string): Promise<Controls> {
    if (backend.startsWith("pi/")) {
      const levels = this.piModel(backend).levels;
      return {
        permission: {
          currentValue: defaultPermission,
          options: [...permissions],
        },
        ...(levels.length > 1
          ? {
              effort: {
                currentValue: "",
                options: levels.map((value) => ({ name: value, value })),
              },
            }
          : {}),
      };
    }
    return this.acp({
      probe: true,
      runId: uid("options"),
      backend,
      selection: { model },
      signal: AbortSignal.timeout(20000),
    });
  }
  async run(req: Request) {
    req.signal.throwIfAborted();
    ensure(req.backend, "请先在设置里连接模型服务或选择外部助手。");
    return req.backend.startsWith("pi/") ? this.pi(req) : this.acp(req);
  }
  async pi(req: Request) {
    const { models, model, name, levels } = this.piModel(req.backend);
    const thinkingLevel = levels.find(
      (level) => level === req.selection?.effort,
    );
    ensure(!req.selection?.effort || thinkingLevel, "当前模型不支持该推理强度");
    const key = this.key(name);
    ensure(key, "请在设置中配置模型密钥");
    const { Agent } = await import("@earendil-works/pi-agent-core");

    let output = "";

    const catalog = () =>
      Object.entries(req.tools)
        .filter(([, tool]) => tool.listed)
        .map(([name, tool]) => ({
          name,
          label: name,
          description: tool.description,
          parameters: tool.parameters,
          execute: async (_id: string, args: unknown) => {
            const data = await tool.call(args);
            const json = JSON.stringify(data);
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    json.length <= resultLimit
                      ? json
                      : JSON.stringify({
                          truncated: true,
                          preview: json.slice(0, 12000),
                          hint: "按偏移分段读取或在程序内筛选结果",
                        }),
                },
              ],
              details: {},
            };
          },
        }));
    const window = new RunWindow(
      req,
      model,
      summarizer(models, model, key, req.budget),
    );
    let streamed = false;
    const agent = new Agent({
      initialState: {
        systemPrompt: systemPrompt(req),
        messages: window.history(),
        model,
        tools: catalog(),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      },
      prepareNextTurnWithContext: ({ context }) => {
        return { context: { ...context, tools: catalog() } };
      },
      prepareRequest: async ({ context }) => {
        const messages = await window.prepare(context.messages);
        req.signal.throwIfAborted();
        req.budget?.request();
        streamed = false;
        // The running loop and Agent.continue() must see the same transcript
        // and the same tools, including those discovered since the first call.
        if (messages !== context.messages) agent.state.messages = messages;
        agent.state.tools = context.tools ?? [];
        return {
          context: { ...context, messages },
          model: { ...model, contextWindow: window.size },
        };
      },
      getApiKey: () => key,
      streamFn: models.streamSimple.bind(models),
      toolExecution: "sequential",
      sessionId: req.runId,
    });
    const stop = () => agent.abort();
    req.signal.addEventListener("abort", stop, { once: true });
    const pending = new Map<object, () => void>();
    req.onSteer?.((text, consumed) => {
      const message = {
        role: "user" as const,
        content: text,
        timestamp: Date.now(),
      };
      pending.set(message, consumed);
      agent.steer(message);
    });
    agent.subscribe((event) => {
      if (event.type === "message_start") {
        pending.get(event.message)?.();
        pending.delete(event.message);
      }
      if (event.type === "message_end" && event.message.role === "assistant")
        req.budget?.record(event.message.usage);
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta"
      ) {
        streamed ||= !!event.assistantMessageEvent.delta;
        output += event.assistantMessageEvent.delta;
        req.delta(event.assistantMessageEvent.delta);
      }
    });
    try {
      req.signal.throwIfAborted();
      await agent.prompt(window.current());
      while (!streamed && !req.signal.aborted) {
        const messages = await window.recover(agent.state.messages);
        if (!messages) break;
        req.signal.throwIfAborted();
        agent.state.messages = messages;
        await agent.continue();
      }
      req.signal.throwIfAborted();
      ensure(
        !agent.state.errorMessage,
        agent.state.errorMessage || "模型服务异常",
      );
      ensure(output, "模型没有返回文本");
      return output;
    } finally {
      window.dispose();
      req.signal.removeEventListener("abort", stop);
    }
  }
  private acp(req: Request): Promise<string>;
  private acp(req: Probe): Promise<Controls>;
  private async acp(req: Request | Probe) {
    const probe = "probe" in req;
    const adapter = this.adapters[req.backend];
    ensure(
      Array.isArray(adapter) && adapter.length,
      "这台设备找不到所选助手，请重新选择。",
    );
    const cwd = join(this.home, "runtime", req.runId);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const env = Object.fromEntries(
      [
        "PATH",
        "HOME",
        "LANG",
        "USER",
        "USERPROFILE",
        "SystemRoot",
        "TMPDIR",
        "APPDATA",
        "LOCALAPPDATA",
      ].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
    );
    const web = webPolicy(
      this.store?.prefs() ?? {},
      req.backend,
      probe ? undefined : req.allowWeb,
    );
    if (req.backend === "codex" && web.search !== "native")
      env.CODEX_CONFIG = JSON.stringify({ web_search: "disabled" });
    const disabled = [
      ...(web.search === "native" ? [] : ["WebSearch"]),
      ...(web.browser === "native" ? [] : ["WebFetch"]),
    ];
    const proc = spawn(adapter[0], adapter.slice(1), {
      cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    proc.stderr.resume();
    proc.on("error", () => {
      proc.stdout.destroy();
    });
    proc.stdin.on("error", () => {});
    const token = uid("bridge") + uid("scope");
    if (!probe) this.bridges.set(token, req.tools);
    const app = client({ name: "suo" })
      .onNotification("session/update", ({ params }) => {
        const data = params.update;
        if (
          !probe &&
          sessionId &&
          params.sessionId === sessionId &&
          (data.sessionUpdate === "tool_call" ||
            data.sessionUpdate === "tool_call_update" ||
            data.sessionUpdate === "plan")
        )
          req.progress?.(data);
        if (
          data.sessionUpdate === "agent_message_chunk" &&
          data.content.type === "text"
        ) {
          output += data.content.text;
          if (!probe) req.delta(data.content.text);
        }
      })
      .onRequest("session/request_permission", async ({ params }) => {
        const option = params.options.find((opt) => opt.kind === "allow_once");
        const ok =
          !probe &&
          option &&
          (await req.permission(
            params.toolCall.title || "外部 Agent 请求权限",
            params.toolCall.rawInput,
          ));
        if (ok)
          return {
            outcome: {
              outcome: "selected" as const,
              optionId: option.optionId,
            },
          };
        return { outcome: { outcome: "cancelled" as const } };
      });
    const conn = app.connect(
      ndJsonStream(
        Writable.toWeb(proc.stdin),
        Readable.toWeb(proc.stdout) as ReadableStream<Uint8Array>,
      ),
    );
    let sessionId = "";
    const cancel = () => {
      if (sessionId)
        void conn.agent.notify("session/cancel", { sessionId }).catch(() => {});
      proc.kill();
    };
    req.signal.addEventListener("abort", cancel, { once: true });
    const startup = setTimeout(() => {
      proc.kill("SIGKILL");
      conn.close();
    }, 20000);
    try {
      const init = await conn.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "suo", version: "0.2.1" },
      });
      ensure(init.protocolVersion === PROTOCOL_VERSION, "不兼容的 ACP 协议");
      const mcpServers =
        !probe && this.url
          ? [
              {
                name: "suo",
                command: process.execPath,
                args: [
                  fileURLToPath(
                    new URL("../../apps/mcp-bridge/index.ts", import.meta.url),
                  ),
                ],
                env: [
                  { name: "SUO_BRIDGE_URL", value: this.url },
                  { name: "SUO_BRIDGE_TOKEN", value: token },
                ],
              },
            ]
          : [];
      const system = probe
        ? ""
        : systemPrompt(mcpServers.length ? req : { ...req, tools: {} }, web);
      const caps = init.agentCapabilities?.sessionCapabilities as
        { systemPrompt?: object } | undefined;
      const elevated = !!caps?.systemPrompt && !!system;
      const session = await conn.agent.request<Session>("session/new", {
        ...(elevated
          ? {
              systemPrompt: {
                mode: "append",
                content: [{ type: "text", text: system }],
              },
            }
          : {}),
        cwd,
        mcpServers,
        ...(req.backend === "claude" && disabled.length
          ? {
              _meta: { claudeCode: { options: { disallowedTools: disabled } } },
            }
          : {}),
      });
      sessionId = session.sessionId;
      const controls = await configure(
        session,
        req.selection || {},
        (method, params) => conn.agent.request(method, params),
      );
      if (probe) return controls;
      clearTimeout(startup);
      await conn.agent.request("session/prompt", {
        sessionId,
        prompt: [
          {
            type: "text",
            text: [!elevated && system, externalTurn(req.context, req.input)]
              .filter(Boolean)
              .join("\n\n"),
          },
        ],
      });
      req.signal.throwIfAborted();
      ensure(output, "Agent 未回复，请检查认证和运行环境");
      return output;
    } catch (error) {
      if (req.signal.aborted) throw req.signal.reason;
      if (error instanceof Problem) throw error;
      throw new Error(
        "助手连接失败。请检查应用是否已安装并登录，或切换其他助手。",
        { cause: error },
      );
    } finally {
      clearTimeout(startup);
      req.signal.removeEventListener("abort", cancel);
      this.bridges.delete(token);
      conn.close();
      proc.kill();
      if (probe) rmSync(cwd, { force: true, recursive: true });
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      }, 1500).unref();
    }
  }
}
type Probe = Pick<Request, "runId" | "backend" | "signal" | "selection"> & {
  probe: true;
};
