import type { Item, Message } from "../contracts/index.ts";
import { replySeparator, type ReplyPart } from "../contracts/events.ts";
import type { RunContext } from "../contracts/run.ts";
import { isTerminalTaskStatus } from "../contracts/tasks.ts";
import type { TaskHost } from "./types.ts";
import type { Budget } from "../autonomy/budget.ts";
import { err } from "../shared/primitives.ts";
import { primaryRunContext } from "./context.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { TaskLimit } from "../autonomy/limits.ts";
import { settleTriggeredTask } from "./triggers.ts";
import { uid, ensure } from "../storage/index.ts";
import { RunScope } from "./scope.ts";

export interface RunStream {
  id: string;
  conversationId: string;
  text: string;
  parts: ReplyPart[];
  afterSeq: number;
  messageId?: string;
}

export function replyPart(stream: RunStream): ReplyPart {
  return {
    offset: stream.text.length,
    afterSeq: stream.afterSeq,
    created: Date.now(),
  };
}

/** Enforce per-turn tokens/cost once per model request in core-owned loops. */
export function requestModelTurn(budget: Budget | undefined, backend: string) {
  if (budget && !capabilities(backend).audited) budget.request();
}

/** Keep cached runtime sessions only while a turn can be resumed. */
export function sessionSurvivesTurn(
  signal: AbortSignal,
  limit: unknown,
  pending: boolean,
) {
  return (
    signal.reason instanceof TaskLimit ||
    (!signal.aborted && (!!limit || pending))
  );
}

function abortError(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

export interface RunLifecycleOptions {
  runId: string;
  conversationId: string;
  messageId?: string;
  stream?: RunStream;
  live?: boolean;
}

export class RunLifecycle {
  readonly work: TaskHost;
  readonly runId: string;
  readonly conversationId: string;
  readonly messageId?: string;
  readonly scope: RunScope;
  readonly stream?: RunStream;
  private cleaned = false;

  private constructor(work: TaskHost, options: RunLifecycleOptions) {
    this.work = work;
    this.runId = options.runId;
    this.conversationId = options.conversationId;
    this.messageId = options.messageId;
    this.scope = new RunScope();
    this.stream = options.stream;
  }

  static register(work: TaskHost, options: RunLifecycleOptions) {
    const lifecycle = new RunLifecycle(work, options);
    work.active.set(lifecycle.runId, lifecycle.controller);
    if (options.live && lifecycle.stream)
      work.live.set(lifecycle.conversationId, lifecycle.stream);
    return lifecycle;
  }

  get controller() {
    return this.scope.controller;
  }

  get signal() {
    return this.scope.signal;
  }

  onDispose(fn: () => void) {
    return this.scope.onDispose(fn);
  }

  patch(changes: Record<string, unknown>) {
    return this.work.s.patchQuiet(this.runId, changes);
  }

  complete(response?: string) {
    let completed = false;
    this.work.s.tx(() => {
      const current = this.work.s.get(this.runId);
      if (current?.kind !== "run" || current.status !== "running") return;
      if (this.messageId) {
        const message = this.work.s.findMessage(this.messageId);
        if (message?.status === "running")
          this.work.s.updateMessage(this.messageId, "done");
      }
      const settled = this.work.s.patch(this.runId, {
        status: "completed",
        ...(response ? { response } : {}),
      });
      settleTriggeredTask(this.work.s, settled);
      completed = true;
    });
    return completed;
  }

  fail(error: unknown) {
    const s = this.work.s;
    const run = s.get(this.runId);
    if (
      run?.kind !== "run" ||
      !["running", "queued"].includes(String(run.status))
    )
      return false;
    const stopped =
      this.controller.signal.aborted ||
      abortError(error) ||
      this.controller.signal.reason instanceof TaskLimit;
    const why = stopped ? "这次回复已停止。" : err(error);
    const text = this.stream?.text ?? "";
    s.tx(() => {
      let replyId: string | undefined;
      if (this.messageId) {
        const message = s.findMessage(this.messageId);
        if (message) {
          const wasRunning = message.status === "running";
          s.updateMessage(this.messageId, stopped ? "cancelled" : "failed");
          if (wasRunning) {
            const parts =
              text && this.stream
                ? [...this.stream.parts, replyPart(this.stream)]
                : undefined;
            replyId = s.add(
              this.conversationId,
              "system",
              text ? text + replySeparator + why : why,
              {
                replyTo: this.messageId,
                error: !stopped,
                runId: this.runId,
                parts,
              },
            ).id;
          }
        }
      }
      const settled = s.patch(this.runId, {
        status: stopped ? "cancelled" : "failed",
        error: why,
        ...(replyId ? { response: replyId } : {}),
      });
      settleTriggeredTask(s, settled);
    });
    return true;
  }

  cleanup() {
    if (this.cleaned) return;
    this.cleaned = true;
    const { work } = this;
    const { s } = work;
    this.scope.dispose();
    work.steering.delete(this.runId);
    for (const row of s.queue("steering"))
      if (row.meta.steerRun === this.runId)
        s.updateMessage(row.id, "queued", { steerRun: null });
    work.active.delete(this.runId);
    if (work.live.get(this.conversationId)?.id === this.runId)
      work.live.delete(this.conversationId);
    if (s.get(this.runId)?.kind === "run")
      s.emit("run.settled", this.conversationId, this.runId);
    work.scheduleDrain();
  }
}

export interface PrimaryRunInput {
  message: Message;
  backend: string;
  model?: string;
  effort?: string;
  source?: string;
  title?: string;
  status?: "queued" | "running";
  live?: boolean;
}

export function createPrimaryRun(work: TaskHost, input: PrimaryRunInput) {
  const { s } = work;
  const message = input.message;
  const conversationId = message.conversationId;
  const conversation = s.need(conversationId, "conversation");
  const queued =
    message.meta.taskId && message.meta.runId
      ? s.need(message.meta.runId, "run")
      : undefined;
  ensure(
    !queued ||
      (queued.status === "queued" &&
        queued.messageId === message.id &&
        queued.taskId === message.meta.taskId),
    "本次执行已处理",
    409,
  );
  const runId = queued?.id ?? uid("run");
  const source = input.source ?? message.source;
  const context = primaryRunContext(work, conversationId, {
    runId,
    message,
    source,
  });
  const status = input.status ?? "running";
  const run = s.tx(() => {
    if (status === "running") {
      ensure(
        !work.live.has(conversationId) && s.msg(message.id).status === "queued",
        "消息已被处理",
        409,
      );
      s.updateMessage(message.id, "running");
      if (queued) s.patch(queued.taskId, { status: "running", runId });
    }
    return s.put(
      "run",
      {
        role: "primary",
        delivery: "unsent",
        conversationId,
        messageId: message.id,
        projectId: context.projectId,
        workspaceId: context.workspace?.id,
        title: (input.title ?? message.text).slice(0, 70),
        status,
        backend: input.backend,
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        authority: context.authority,
        mode: context.mode,
        capability: context.capability,
        source,
      },
      runId,
    );
  });
  const stream: RunStream = {
    id: runId,
    conversationId,
    text: "",
    parts: [],
    afterSeq: conversation.lastSeq ?? message.seq,
    messageId: message.id,
  };
  const lifecycle = RunLifecycle.register(work, {
    runId,
    conversationId,
    messageId: message.id,
    stream,
    live: input.live ?? status === "running",
  });
  return { run, context, lifecycle, stream };
}

export function waitForStoreEvent(
  store: TaskHost["s"],
  signal: AbortSignal,
  predicate?: (event: {
    type?: string;
    conversationId?: string;
    ref?: string;
  }) => boolean,
) {
  return new Promise<void>((resolve) => {
    const done = () => {
      store.events.off("event", onEvent);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const onEvent = (event: {
      type?: string;
      conversationId?: string;
      ref?: string;
    }) => {
      if (!predicate || predicate(event)) done();
    };
    store.events.on("event", onEvent);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

export {
  finalizeOwnerWorkspaces,
  type WorkspaceHost,
} from "../workspaces/ownership.ts";
