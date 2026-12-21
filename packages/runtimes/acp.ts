import { ensure, uid, Problem } from "../storage/index.ts";
import { webPolicy } from "../tools/web.ts";
import { configure, type Controls, type Session } from "./options.ts";
import { systemPrompt, externalTurn } from "./prompt.ts";
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";
import type { Request, Runtimes, Reflection } from "./index.ts";

type Probe = Pick<Request, "runId" | "backend" | "signal" | "selection"> & {
  probe: true;
};

export function runAcp(runtime: Runtimes, req: Probe): Promise<Controls>;
export function runAcp(
  runtime: Runtimes,
  req: Request | Reflection,
): Promise<string>;
export async function runAcp(
  runtime: Runtimes,
  req: Request | Reflection | Probe,
): Promise<string | Controls> {
  const probe = "probe" in req;
  const reflection = "instruction" in req;
  const conversation = "context" in req;
  const adapter = runtime.adapters[req.backend];
  ensure(
    Array.isArray(adapter) && adapter.length,
    "This device cannot find the selected assistant; choose another.",
  );
  const binding = conversation ? req.session : undefined;
  const remote = "context" in req && !!req.context.workspace?.ssh;
  const temporary = join(runtime.home, "runtime", req.runId);
  const cwd = remote ? temporary : (binding?.directory ?? temporary);
  if (binding) mkdirSync(binding.directory, { recursive: true, mode: 0o700 });
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = { ...process.env };
  const web = webPolicy(
    runtime.store?.prefs() ?? {},
    req.backend,
    reflection ? false : probe ? undefined : req.allowWeb,
  );
  if (req.backend === "codex" && web.search !== "native")
    env.CODEX_CONFIG = JSON.stringify({ web_search: "disabled" });
  const disabled = [
    ...(web.search === "native" ? [] : ["WebSearch"]),
    ...(web.browser === "native" ? [] : ["WebFetch"]),
    ...(remote || reflection
      ? [
          "Bash",
          "Edit",
          "Write",
          "MultiEdit",
          "NotebookEdit",
          "Read",
          "Glob",
          "Grep",
          "LS",
        ]
      : []),
  ];
  const proc = spawn(adapter[0], adapter.slice(1), {
    cwd,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let stderr = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-2000);
  });
  proc.on("error", () => {
    proc.stdout.destroy();
  });
  proc.stdin.on("error", () => {});
  const token = uid("bridge") + uid("scope");
  if (conversation) runtime.bridges.set(token, req.tools);
  const app = client({ name: "suo" })
    .onNotification("session/update", ({ params }) => {
      if (!sessionId || params.sessionId !== sessionId) return;
      const data = params.update;
      if (
        conversation &&
        (data.sessionUpdate === "tool_call" ||
          data.sessionUpdate === "tool_call_update" ||
          data.sessionUpdate === "plan")
      )
        req.progress?.(data);
      if (
        data.sessionUpdate === "usage_update" &&
        conversation
      ) {
        const update = data as { used?: number; size?: number };
        req.budget?.recordContext(update.used, update.size);
      }
      if (
        data.sessionUpdate === "agent_message_chunk" &&
        data.content.type === "text"
      ) {
        output += data.content.text;
        if (conversation) req.delta(data.content.text);
      }
    })
    .onRequest("session/request_permission", async ({ params }) => {
      const option =
        params.options.find((opt) => opt.kind === "allow_once") ??
        params.options.find((opt) => opt.kind === "allow_always");
      if (!conversation || !sessionId || params.sessionId !== sessionId || !option) {
        return { outcome: { outcome: "cancelled" as const } };
      }
      const title = params.toolCall.title || "External agent requests permission";
      const isSuoTool = /\bsuo_[a-z0-9_]+|mcp__suo__/i.test(
        `${title} ${params.toolCall.toolCallId ?? ""}`,
      );
      if (isSuoTool) {
        return {
          outcome: {
            outcome: "selected" as const,
            optionId: option.optionId,
          },
        };
      }
      const ok =
        !remote &&
        (await req.permission({
          title,
          kind: params.toolCall.kind ?? undefined,
          rawInput: params.toolCall.rawInput,
          isSuoTool: false,
        }));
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
    ensure(init.protocolVersion === PROTOCOL_VERSION, "Incompatible ACP protocol");
    const mcpServers =
      conversation && runtime.url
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
                { name: "SUO_BRIDGE_URL", value: runtime.url },
                { name: "SUO_BRIDGE_TOKEN", value: token },
              ],
            },
          ]
        : [];
    const system = reflection
      ? req.instruction
      : probe
        ? ""
        : systemPrompt(
            req.context,
            mcpServers.length ? req.tools : {},
            req.backend,
            web,
          );
    const caps = init.agentCapabilities?.sessionCapabilities as
      { systemPrompt?: object } | undefined;
    const elevated = !!caps?.systemPrompt && !!system;
    const payload = {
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
    };
    const previous = binding?.previous;
    let resumed: Session | undefined;
    if (previous) {
      const features = init.agentCapabilities;
      const methods = [
        ...(features?.sessionCapabilities?.resume ? ["session/resume"] : []),
        ...(features?.loadSession ? ["session/load"] : []),
      ];
      for (const method of methods) {
        try {
          const state = await conn.agent.request<Session>(method, {
            ...payload,
            sessionId: previous,
          });
          resumed = { ...state, sessionId: previous };
          break;
        } catch {
          req.signal.throwIfAborted();
        }
      }
    }
    const session =
      resumed ?? (await conn.agent.request<Session>("session/new", payload));
    sessionId = session.sessionId;
    const controls = await configure(
      session,
      { ...req.selection },
      (method, params) => conn.agent.request(method, params),
      !probe,
    );
    if (probe) return controls;
    clearTimeout(startup);
    await conn.agent.request("session/prompt", {
      sessionId,
      prompt: [
        {
          type: "text",
          text: [
            !elevated && !resumed && system,
            reflection
              ? req.input
              : externalTurn(
                  resumed && binding ? binding.delta : req.context,
                  req.input,
                ),
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
    });
    req.signal.throwIfAborted();
    ensure(output, "Agent returned no reply; check authentication and the runtime environment");
    binding?.opened(sessionId);
    return output;
  } catch (error) {
    if (req.signal.aborted) throw req.signal.reason;
    if (error instanceof Problem) throw error;
    throw new Error(
      stderr.trim()
        ? `Failed to connect to the assistant: ${stderr.trim().slice(-400)}`
        : "Failed to connect to the assistant. Check that the app is installed and signed in, or switch assistants.",
      { cause: error },
    );
  } finally {
    clearTimeout(startup);
    req.signal.removeEventListener("abort", cancel);
    runtime.bridges.delete(token);
    conn.close();
    proc.kill();
    if (!binding || remote) rmSync(cwd, { force: true, recursive: true });
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }, 1500).unref();
  }
}
