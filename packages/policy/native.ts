import { mainConversationId } from "../contracts/conversation.ts";
import { expireApproval } from "./expire.ts";
import type { PolicyHost } from "./types.ts";
import type { Item } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";

export function nativePermission(
  work: PolicyHost,
  run: RunContext,
  signal: AbortSignal,
) {
  return async (request: {
    title: string;
    kind?: string;
    rawInput?: unknown;
    isSuoTool?: boolean;
  }) => {
    if (request.isSuoTool) return true;
    const kind = request.kind ?? "";
    const args =
      request.rawInput && typeof request.rawInput === "object"
        ? (request.rawInput as Record<string, unknown>)
        : {};
    try {
      if (kind === "execute") {
        if (run.mode === "plan") return false;
        const command =
          typeof args.command === "string"
            ? args.command
            : typeof args.cmd === "string"
              ? args.cmd
              : "";
        await work.checkAction(
          run,
          "native_execute",
          { args: { command }, title: request.title },
          signal,
          { shell: true, approval: request.title },
        );
        return true;
      }
      const effect =
        kind === "delete"
          ? "delete"
          : kind === "edit" || kind === "write"
            ? "change"
            : ["read", "search", "think", "fetch"].includes(kind)
              ? "read"
              : "change";
      await work.checkAction(
        run,
        "native_" + (kind || "tool"),
        { args, title: request.title },
        signal,
        { effect, approval: request.title },
      );
      return true;
    } catch {
      return false;
    }
  };
}

export async function nativeApproval(
  this: PolicyHost,
  conversationId: string,
  title: string,
  details: unknown,
  signal: AbortSignal,
) {
  return (
    (await waitForOwner(this, { conversationId } as RunContext, title, details, signal))
      .status === "approved"
  );
}

export function waitForOwner(
  work: PolicyHost,
  run: Pick<RunContext, "conversationId" | "runId" | "projectId" | "workspace" | "authority" | "mode">,
  title: string,
  details: unknown,
  signal: AbortSignal,
  canPersist?: () => boolean,
) {
  signal.throwIfAborted();
  const conversationId = run.conversationId ?? mainConversationId;
  const a = work.approval(conversationId, "native", title, details ?? {});
  return new Promise<Item>((resolve) => {
    const done = () => {
      work.waiting.delete(a.id);
      clearTimeout(timer);
      signal.removeEventListener("abort", expire);
      resolve(work.s.need(a.id, "approval"));
      work.behaviors.get(signal)?.wake();
    };
    const expire = () => {
      expireApproval(work.s, a);
      done();
    };
    const timer = a.expires === null ? undefined : setTimeout(expire, a.expires - Date.now());
    work.waiting.set(a.id, Object.assign(done, { canPersist }));
    if (signal.aborted) expire();
    else signal.addEventListener("abort", expire, { once: true });
  });
}

export async function afterAction(this: PolicyHost, operation: Item) {
  try {
    await this.post(
      operation.conversationId,
      { id: operation.id, kind: operation.title, action: { name: operation.title, status: "completed" } },
      "after_action",
      operation.decisionId ? this.active.get(operation.decisionId) : undefined,
    );
  } catch {
    // Keep completed operation state when post-action rules fail.
  }
}
