import { ensure, uid, Problem } from "../storage/index.ts";
import {
  configure,
  probeCatalog,
  type AcpCatalog,
  type Controls,
  type Selection,
  type Session,
} from "./options.ts";
import type { AdapterPermissionMapping } from "./adapters.ts";
import { tryResumeSession, type AgentResumeCapabilities } from "./acpResume.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { mkdirSync, rmSync } from "node:fs";
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";
import type { Request, Runtimes } from "./index.ts";
import { replyOutput } from "./replyOutput.ts";
import type { ProgressUpdate } from "./progress.ts";
import type { Budget } from "../autonomy/budget.ts";

const STARTUP_MS = 20_000;
const CANCEL_MS = 15_000;
const IDLE_MS = 10 * 60_000;

export interface AcpOpenOptions {
  adapter: string[];
  backend: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  remote: boolean;
  disabled: string[];
  meta?: Record<string, unknown>;
  system: string;
  previous?: string;
  selection?: Selection;
  permission?: AdapterPermissionMapping;
  conversation: boolean;
  cleanupCwd: boolean;
  persistentKey?: string;
  signal: AbortSignal;
}

interface TurnHooks {
  accepted: () => void;
  conversation: boolean;
  remote: boolean;
  output: ReturnType<typeof replyOutput>;
  messageId?: string;
  startsReply: boolean;
  suoTools: Set<string>;
  progress?: (event: ProgressUpdate) => void;
  budget?: Budget;
  permission?: Request["permission"];
}

export class AcpSession {
  readonly key?: string;
  readonly backend: string;
  readonly fingerprint: string;
  readonly token = uid("bridge") + uid("scope");
  readonly cwd: string;
  readonly cleanupCwd: boolean;
  private readonly runtime: Runtimes;
  private readonly proc: ChildProcess;
  private readonly conn: ReturnType<ReturnType<typeof client>["connect"]>;
  private readonly onClosed: () => void;
  private sessionId = "";
  private elevated = false;
  private resumed = false;
  private used = false;
  private closed = false;
  private stderr = "";
  private controls: Controls = {};
  private catalog?: AcpCatalog;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private active?: TurnHooks;

  private constructor(
    runtime: Runtimes,
    opts: AcpOpenOptions,
    fingerprint: string,
    onClosed: () => void,
  ) {
    this.runtime = runtime;
    this.key = opts.persistentKey;
    this.backend = opts.backend;
    this.fingerprint = fingerprint;
    this.cwd = opts.cwd;
    this.cleanupCwd = opts.cleanupCwd;
    this.onClosed = onClosed;
    mkdirSync(opts.cwd, { recursive: true, mode: 0o700 });
    this.proc = spawn(opts.adapter[0], opts.adapter.slice(1), {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-2000);
    });
    this.proc.on("error", () => {
      this.proc.stdout?.destroy();
    });
    this.proc.stdin?.on("error", () => {});
    this.proc.once("exit", () => this.dispose());

    const app = client({ name: "suo" })
      .onNotification("session/update", ({ params }) => {
        const turn = this.active;
        if (!turn || !this.sessionId || params.sessionId !== this.sessionId)
          return;
        const data = params.update;
        if (data.sessionUpdate === "tool_call") turn.startsReply = true;
        if (
          turn.conversation &&
          (data.sessionUpdate === "tool_call" ||
            data.sessionUpdate === "tool_call_update" ||
            data.sessionUpdate === "plan")
        ) {
          turn.accepted();
          turn.progress?.(data);
        }
        if (data.sessionUpdate === "usage_update" && turn.conversation) {
          const update = data as { used?: number; size?: number };
          turn.budget?.recordContext(update.used, update.size);
        }
        if (
          data.sessionUpdate === "agent_message_chunk" &&
          data.content.type === "text" &&
          data.content.text
        ) {
          turn.accepted();
          const startsReply =
            data.messageId && turn.messageId
              ? data.messageId !== turn.messageId
              : turn.startsReply;
          turn.output.append(data.content.text, startsReply);
          turn.messageId = data.messageId ?? turn.messageId;
          turn.startsReply = false;
        }
      })
      .onRequest("session/request_permission", async ({ params }) => {
        const turn = this.active;
        const option =
          params.options.find((opt) => opt.kind === "allow_once") ??
          params.options.find((opt) => opt.kind === "allow_always");
        if (
          !turn?.conversation ||
          !turn.permission ||
          !this.sessionId ||
          params.sessionId !== this.sessionId ||
          !option
        )
          return { outcome: { outcome: "cancelled" as const } };
        turn.accepted();
        const title =
          params.toolCall.title || "External agent requests permission";
        const rawName = title.trim();
        const suoMatch = /^(?:mcp__suo__|suo_)([a-z0-9_]+)$/i.exec(rawName);
        const toolKind = params.toolCall.kind ?? undefined;
        const isSuoTool =
          !!suoMatch &&
          turn.suoTools.has(suoMatch[1]) &&
          toolKind !== "execute" &&
          toolKind !== "delete";
        if (isSuoTool)
          return {
            outcome: {
              outcome: "selected" as const,
              optionId: option.optionId,
            },
          };
        const ok =
          !turn.remote &&
          (await turn.permission({
            title,
            kind: toolKind,
            rawInput: params.toolCall.rawInput,
            isSuoTool: false,
          }));
        return ok
          ? {
              outcome: {
                outcome: "selected" as const,
                optionId: option.optionId,
              },
            }
          : { outcome: { outcome: "cancelled" as const } };
      });

    this.conn = app.connect(
      ndJsonStream(
        Writable.toWeb(this.proc.stdin!),
        Readable.toWeb(this.proc.stdout!) as ReadableStream<Uint8Array>,
      ),
    );
  }

  static async open(
    runtime: Runtimes,
    opts: AcpOpenOptions,
    fingerprint: string,
    probe: boolean,
    onClosed: () => void,
    tools?: Request["tools"],
  ) {
    const instance = new AcpSession(runtime, opts, fingerprint, onClosed);
    if (opts.conversation && tools) runtime.bridges.set(instance.token, tools);
    const startup = setTimeout(() => instance.close(), STARTUP_MS);
    const abort = () => instance.close();
    opts.signal.addEventListener("abort", abort, { once: true });
    try {
      const init = await instance.conn.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "suo", version: "0.2.1" },
      });
      ensure(
        init.protocolVersion === PROTOCOL_VERSION,
        "Incompatible ACP protocol",
      );
      const mcpServers =
        opts.conversation && runtime.url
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
                  { name: "SUO_BRIDGE_TOKEN", value: instance.token },
                ],
              },
            ]
          : [];
      const caps = init.agentCapabilities?.sessionCapabilities as
        { systemPrompt?: object } | undefined;
      instance.elevated = !!caps?.systemPrompt && !!opts.system;
      const payload = {
        ...(instance.elevated
          ? {
              systemPrompt: {
                mode: "append",
                content: [{ type: "text", text: opts.system }],
              },
            }
          : {}),
        cwd: opts.cwd,
        mcpServers,
        ...(opts.meta && Object.keys(opts.meta).length
          ? { _meta: opts.meta }
          : {}),
      };
      const resumed = opts.previous
        ? await tryResumeSession(
            (method, params) =>
              instance.conn.agent.request<Session>(method, params),
            init.agentCapabilities as AgentResumeCapabilities | undefined,
            opts.previous,
            payload,
            opts.signal,
          )
        : undefined;
      const session =
        resumed ??
        (await instance.conn.agent.request<Session>("session/new", payload));
      instance.sessionId = session.sessionId;
      instance.resumed = !!resumed;
      const send = (method: string, params: Record<string, string>) =>
        instance.conn.agent.request<{ configOptions?: Session["configOptions"] }>(
          method,
          params,
        );
      if (probe) {
        instance.catalog = await probeCatalog(session, send, opts.permission);
      }
      instance.controls = await configure(
        session,
        { ...opts.selection },
        send,
        !probe,
        opts.permission,
      );
      if (!probe) runtime.recordAcpControls(opts.backend, instance.controls);
      return instance;
    } catch (error) {
      instance.close();
      throw instance.wrapError(error, opts.signal);
    } finally {
      clearTimeout(startup);
      opts.signal.removeEventListener("abort", abort);
    }
  }

  get alive() {
    return !this.closed && this.proc.exitCode === null;
  }

  get initialControls() {
    return this.controls;
  }

  get probedCatalog() {
    return this.catalog;
  }

  get isResumed() {
    return this.resumed || this.used;
  }

  get hasElevatedSystem() {
    return this.elevated;
  }

  get id() {
    return this.sessionId;
  }

  async prompt(
    text: string,
    opts: {
      conversation: boolean;
      remote: boolean;
      signal: AbortSignal;
      tools?: Request["tools"];
      delta?: Request["delta"];
      progress?: (event: ProgressUpdate) => void;
      budget?: Budget;
      permission?: Request["permission"];
      onSteer?: Request["onSteer"];
      accepted?: () => void;
    },
  ) {
    this.clearIdle();
    if (opts.conversation && opts.tools)
      this.runtime.bridges.set(this.token, opts.tools);
    const steers: { text: string; consumed: () => void }[] = [];
    let cancelling = false;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    const clearCancelTimer = () => {
      if (cancelTimer) clearTimeout(cancelTimer);
      cancelTimer = undefined;
    };
    const sendCancel = () => {
      if (cancelling || !this.sessionId || !this.alive) return;
      cancelling = true;
      void this.conn.agent
        .notify("session/cancel", { sessionId: this.sessionId })
        .catch(() => {});
      cancelTimer = setTimeout(() => this.close(), CANCEL_MS);
      cancelTimer.unref();
    };
    const onAbort = () => sendCancel();
    opts.signal.addEventListener("abort", onAbort, { once: true });
    opts.onSteer?.((note, consumed) => {
      steers.push({ text: note, consumed });
      sendCancel();
    });

    const turn: TurnHooks = {
      accepted: () => {
        this.used = true;
        opts.accepted?.();
      },
      conversation: opts.conversation,
      remote: opts.remote,
      output: replyOutput(opts.delta),
      startsReply: true,
      suoTools: new Set(Object.keys(opts.tools ?? {})),
      progress: opts.progress,
      budget: opts.budget,
      permission: opts.permission,
    };
    this.active = turn;
    let currentPrompt = text;
    try {
      while (true) {
        cancelling = false;
        clearCancelTimer();
        try {
          const res = (await this.conn.agent.request("session/prompt", {
            sessionId: this.sessionId,
            prompt: [{ type: "text", text: currentPrompt }],
          })) as {
            stopReason?: string;
            usage?: {
              totalTokens?: number | null;
              inputTokens?: number | null;
              outputTokens?: number | null;
              thoughtTokens?: number | null;
              cachedReadTokens?: number | null;
              cachedWriteTokens?: number | null;
            } | null;
          };
          if (res?.stopReason && res.stopReason !== "cancelled")
            turn.accepted();
          const u = res?.usage;
          if (u && opts.budget) {
            const cacheRead = u.cachedReadTokens ?? 0;
            const cacheWrite = u.cachedWriteTokens ?? 0;
            const rawInput = u.inputTokens ?? 0;
            const output = u.outputTokens ?? 0;
            const thought = u.thoughtTokens ?? 0;
            const input =
              rawInput >= cacheRead + cacheWrite &&
              (!u.totalTokens || u.totalTokens <= rawInput + output + thought)
                ? rawInput - cacheRead - cacheWrite
                : rawInput;
            opts.budget.record({
              input,
              output,
              cacheRead,
              cacheWrite,
              cost: { total: 0 },
            });
          }
        } catch (error) {
          if (opts.signal.aborted) throw opts.signal.reason;
          if (!steers.length || !this.alive) throw error;
        }
        clearCancelTimer();
        opts.signal.throwIfAborted();
        this.used = true;
        if (!steers.length) break;
        const batch = steers.splice(0);
        for (const item of batch) item.consumed();
        turn.startsReply = true;
        turn.messageId = undefined;
        currentPrompt = batch.map((item) => item.text).join("\n\n");
      }
      ensure(
        turn.output.text,
        "Agent returned no reply; check authentication and the runtime environment",
      );
      return turn.output.text;
    } catch (error) {
      if (opts.signal.aborted || !this.alive) this.close();
      throw this.wrapError(error, opts.signal);
    } finally {
      clearCancelTimer();
      opts.signal.removeEventListener("abort", onAbort);
      if (this.active === turn) this.active = undefined;
      if (this.key && this.alive) this.armIdle();
    }
  }

  close() {
    if (this.closed) return;
    this.dispose();
    this.conn.close();
    this.proc.kill();
    const proc = this.proc;
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }, 1500).unref();
  }

  private dispose() {
    if (this.closed) return;
    this.closed = true;
    this.clearIdle();
    this.runtime.bridges.delete(this.token);
    this.onClosed();
    if (this.cleanupCwd) rmSync(this.cwd, { force: true, recursive: true });
  }

  private armIdle() {
    this.clearIdle();
    this.idleTimer = setTimeout(() => this.close(), IDLE_MS);
    this.idleTimer.unref();
  }

  private clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private wrapError(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return signal.reason;
    if (error instanceof Problem) return error;
    return new Error(
      this.stderr.trim()
        ? `Failed to connect to the assistant: ${this.stderr.trim().slice(-400)}`
        : "Failed to connect to the assistant. Check that the app is installed and signed in, or switch assistants.",
      { cause: error },
    );
  }
}
