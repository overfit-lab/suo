import { z } from "zod";
import {
  forkSelection,
  mainConversationId,
  workspaceModes,
} from "../contracts/conversation.ts";
import { permissionValues, type PermissionMode } from "../contracts/permissions.ts";
import { resolveSessionModel } from "../context/modelSettings.ts";
import { messageForAgent } from "../context/agentView.ts";
import { ensure, uid } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import type { ToolHost } from "./types.ts";
import type { Expose } from "./index.ts";
import { id, text } from "./index.ts";

const PERMISSION_RANK: Record<string, number> = {
  plan: 0,
  ask: 1,
  auto: 2,
  full: 3,
};

function capPermission(
  requested: string | undefined,
  parent: string,
): PermissionMode {
  const parentRank = PERMISSION_RANK[parent] ?? PERMISSION_RANK.auto;
  if (!requested || !(requested in PERMISSION_RANK)) {
    return (parent as PermissionMode) || "auto";
  }
  const reqRank = PERMISSION_RANK[requested];
  return (reqRank <= parentRank ? requested : parent) as PermissionMode;
}

function sessionStatus(work: ToolHost, session: Item): {
  status: "running" | "queued" | "idle" | "failed" | "cancelled";
  reply?: string;
  error?: string;
} {
  const { s } = work;
  const messages = s.messages(session.id);
  const runs = s.all("run", session.id);
  if (
    work.live.has(session.id) ||
    messages.some((m) => m.status === "running") ||
    runs.some((r) => r.status === "running")
  ) {
    return { status: "running" };
  }
  if (
    s.queue().some((m) => m.conversationId === session.id) ||
    messages.some((m) => m.status === "queued") ||
    runs.some((r) => r.status === "queued")
  ) {
    return { status: "queued" };
  }
  const lastAssistant = [...messages]
    .reverse()
    .find((m) => m.role === "assistant" && !m.meta.suppressed);
  const latestRun = runs[0];
  if (latestRun?.status === "failed") {
    return {
      status: "failed",
      reply: lastAssistant?.text,
      error: typeof latestRun.error === "string" ? latestRun.error : undefined,
    };
  }
  if (latestRun?.status === "cancelled") {
    return {
      status: "cancelled",
      reply: lastAssistant?.text,
    };
  }
  return { status: "idle", reply: lastAssistant?.text };
}

function summarizeSession(work: ToolHost, session: Item) {
  const state = sessionStatus(work, session);
  return {
    id: session.id,
    conversationId: session.id,
    title: session.title,
    status: state.status,
    preset: session.preset ?? undefined,
    background: !!session.background,
    projectId: session.projectId,
    workspaceMode: session.workspaceMode,
    permission: session.permission,
    ...(state.reply ? { reply: state.reply } : {}),
    ...(state.error ? { error: state.error } : {}),
  };
}

function isSettled(status: string): boolean {
  return status !== "running" && status !== "queued";
}

export function sessionTools(
  work: ToolHost,
  run: RunContext,
  expose: Expose,
) {
  const { s, conversations } = work;
  const conversationId = run.conversationId ?? mainConversationId;
  const conversation = s.need(conversationId, "conversation");

  const ownedChildren = () =>
    s
      .all("conversation")
      .filter((row) => row.parentId === conversationId && !row.archived);

  const requireOwned = (targetId: string): Item => {
    const row = s.get(targetId);
    ensure(
      row && row.kind === "conversation" && row.parentId === conversationId,
      "No access to this child session",
      403,
    );
    return row;
  };

  expose(
    "spawn_session",
    "Start a child session to handle work asynchronously or in parallel. Pass preset to select a configured model tier, and call wait_sessions if you need results before replying.",
    {
      title: text.max(120).describe("Short title for the child session"),
      prompt: text.describe("Complete brief and instructions for the child session"),
      preset: z
        .string()
        .trim()
        .min(1)
        .max(48)
        .optional()
        .describe("Execution preset ID or name"),
      projectId: id
        .min(1)
        .optional()
        .describe("Target project ID (defaults to current project)"),
      workspaceMode: z
        .enum(workspaceModes)
        .default("shared")
        .describe("shared or isolated working copy (SSH projects always use shared)"),
      permission: z
        .enum(permissionValues)
        .optional()
        .describe("Permission mode (e.g. plan for read-only review); capped at parent permission"),
      fork: forkSelection
        .optional()
        .describe("Optional fork selection from the parent conversation (same project only)"),
      isolatedContext: z
        .boolean()
        .default(false)
        .describe("When true, omit personal memory and profile for independent/blind review"),
      background: z
        .boolean()
        .default(true)
        .describe("When true, fold under the parent conversation until opened or promoted to foreground"),
      model: z.string().trim().min(1).max(300).optional(),
      effort: z.string().trim().min(1).max(100).optional(),
    },
    async (args) => {
      ensure(ownedChildren().length < 16, "Child session limit reached");
      const targetProjectId = args.projectId ?? conversation.projectId;
      const targetProject = s.need(targetProjectId, "project");
      const effectiveWorkspaceMode =
        args.workspaceMode === "isolated" && targetProject.projectKind === "ssh"
          ? "shared"
          : args.workspaceMode;
      const resolved = resolveSessionModel(s.prefs(), conversation, {
        preset: args.preset,
        model: args.model,
        effort: args.effort,
      });
      const effectivePermission = capPermission(
        args.permission ?? resolved.permission,
        String(conversation.permission || "auto"),
      );
      const canFork =
        !!args.fork &&
        targetProjectId === conversation.projectId &&
        conversation.visibility === "private";
      const input = {
        title: args.title,
        projectId: targetProjectId,
        workspaceMode: effectiveWorkspaceMode,
        ...(canFork ? { forkFrom: { conversationId, ...args.fork } } : { parentId: conversationId }),
        backend: resolved.backend || undefined,
        model: resolved.model,
        effort: resolved.effort,
        permission: effectivePermission,
        preset: resolved.presetId,
        background: args.background,
        isolatedContext: args.isolatedContext,
      };
      const prepared = await conversations.prepareIsolated(input);
      try {
        const result = s.tx(() => {
          const created = conversations.new(input, "agent", prepared);
          const sent = conversations.send(
            created.id,
            { text: args.prompt, clientMessageId: uid("spawn") },
            "delegate",
            {
              cause: run.runId,
              model: resolved.model ?? undefined,
              effort: resolved.effort ?? undefined,
            },
          );
          return { created, messageId: sent.messageId };
        });
        work.scheduleDrain();
        return {
          ...summarizeSession(work, result.created),
          messageId: result.messageId,
          backend: resolved.backend || undefined,
          model: resolved.model ?? undefined,
          effort: resolved.effort ?? undefined,
        };
      } catch (error) {
        if (prepared) work.workspaces.release(prepared.workspaceId);
        throw error;
      }
    },
  );

  expose(
    "wait_sessions",
    "Wait for child sessions to finish their current run and return their replies. Omit ids to wait for all active child sessions; set timeout=0 to check status immediately.",
    {
      ids: z.union([id, z.array(id)]).optional(),
      timeout: z.number().nonnegative().max(2147483).optional(),
    },
    async ({ ids, timeout }, signal) => {
      const targetIds: string[] =
        ids === undefined
          ? ownedChildren().map((c) => c.id)
          : (typeof ids === "string" ? [ids] : (ids as string[]));
      const targets: Item[] = targetIds.map((targetId) => requireOwned(targetId));
      const snapshot = () =>
        Object.fromEntries(
          targets.map((child) => {
            const latest = s.need(child.id, "conversation");
            return [child.id, summarizeSession(work, latest)];
          }),
        );
      const allDone = () =>
        targets.every((child) => isSettled(sessionStatus(work, child).status));

      if (timeout === 0 || allDone()) return snapshot();

      const deadlineMs = (timeout ?? 300) * 1000;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          s.events.off("event", check);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const check = () => {
          if (allDone()) finish();
        };
        const timer = setTimeout(finish, deadlineMs);
        timer.unref?.();
        s.events.on("event", check);
        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });
        check();
      });
      return snapshot();
    },
  );

  expose(
    "send_session",
    "Send a follow-up message or correction to an existing child session.",
    { id, text },
    ({ id: targetId, text: body }) => {
      const child = requireOwned(targetId);
      const sent = conversations.send(
        child.id,
        { text: body, clientMessageId: uid("send") },
        "delegate",
        { cause: run.runId },
      );
      work.scheduleDrain();
      return {
        ...summarizeSession(work, child),
        messageId: sent.messageId,
      };
    },
  );

  expose(
    "read_session",
    "Read a child session's status and recent messages.",
    {
      id,
      limit: z.number().int().min(1).max(40).default(10).optional(),
    },
    ({ id: targetId, limit = 10 }) => {
      const child = requireOwned(targetId);
      const messages = s
        .messages(child.id)
        .filter((m) => !m.meta.suppressed)
        .slice(-limit)
        .map(messageForAgent);
      return {
        ...summarizeSession(work, child),
        messages,
      };
    },
  );

  expose(
    "list_sessions",
    "List child sessions owned by this conversation and their current states.",
    {},
    () => ownedChildren().map((child) => summarizeSession(work, child)),
  );

  expose(
    "cancel_session",
    "Stop an active run in a child session and optionally archive it.",
    {
      id,
      archive: z.boolean().default(false).optional(),
    },
    ({ id: targetId, archive }) => {
      const child = requireOwned(targetId);
      for (const runRow of s.all("run", child.id)) {
        if (runRow.status === "running") {
          work.active.get(runRow.id)?.abort();
        }
      }
      for (const msg of s.queue()) {
        if (msg.conversationId === child.id) {
          s.updateMessage(msg.id, "cancelled");
        }
      }
      if (archive) {
        conversations.change(child.id, { archived: true });
      }
      return summarizeSession(work, s.need(child.id, "conversation"));
    },
  );
}
