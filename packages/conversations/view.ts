import {
  activityFor,
  activityId,
  taskActivity as taskActivityRows,
} from "./activity.ts";
import { contextUsage } from "../context/usage.ts";
import { bindingKey } from "../storage/sessions.ts";
import { resolveConversationModel } from "../context/modelSettings.ts";
import { transport } from "../runtimes/capabilities.ts";
import type { ReplyPart } from "../contracts/events.ts";
import type { Message } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import type { Conversations } from "./index.ts";

export interface ConversationViewHost {
  s: Store;
  live: Map<
    string,
    { id: string; text: string; parts?: ReplyPart[]; afterSeq?: number }
  >;
  conversations: Pick<Conversations, "s" | "reference">;
  runtime: { window(backend?: string): number | undefined };
  shell(): {
    conversations: Array<{
      id: string;
      title: string;
      archived?: boolean;
      parentId?: string | null;
      projectId?: string | null;
    }>;
  };
}

export function conversationFeed(
  core: ConversationViewHost,
  id: string,
  options: { beforeSeq?: number; limit?: number } = {},
) {
  const s = core.s;
  const conversation = s.need(id, "conversation");
  const messages = s.messages(
    id,
    options.beforeSeq,
    Math.min(250, Math.max(1, options.limit ?? 100)),
  );
  const live = core.live.get(id);
  const turns = activityFor(s, id, messages, live?.id);
  const resolved =
    s.get(bindingKey(id)) ?? resolveConversationModel(s.prefs(), conversation);
  const external = !!resolved.backend && transport(resolved.backend) === "acp";
  let contextWindow: number | undefined;
  try {
    contextWindow = core.runtime.window(resolved.backend);
  } catch {
    contextWindow = undefined;
  }
  const fileIds = new Set<string>();
  for (const row of messages) {
    const files = row.meta?.files;
    if (Array.isArray(files)) {
      for (const fileId of files)
        if (typeof fileId === "string" && fileId) fileIds.add(fileId);
    }
  }
  const fileTitles: Record<string, string> = {};
  if (fileIds.size) {
    for (const raw of s.db
      .prepare(
        `SELECT id, json_extract(payload,'$.title') AS title
         FROM items WHERE kind='file' AND id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...fileIds]))) {
      const row = raw as Record<string, unknown>;
      if (typeof row.title === "string")
        fileTitles[String(row.id)] = row.title;
    }
  }
  return {
    messages: messages.map((row) => ({
      ...row,
      reference: core.conversations.reference(row),
      activity: turns.get(activityId(row) ?? ""),
    })),
    live: live ? { ...live, activity: turns.get(live.id) } : null,
    fileTitles,
    context: contextUsage(s, id, {
      window: contextWindow,
      external,
      model: resolved.model,
    }),
    cursor: s.cursor(),
    historyRevision: conversation.historyRevision || 0,
    revision: conversation.revision,
  };
}

export function messageThread(s: Store, id: string) {
  const message = s.msg(id);
  const run = s
    .all("run", message.conversationId)
    .find((item) => item.messageId === id);
  return {
    msg: message,
    run,
    response: run?.response
      ? (s.findMessage(String(run.response)) ?? null)
      : null,
    approval:
      run?.status === "running"
        ? s
            .all("approval", message.conversationId, 100)
            .find(
              (approval) =>
                approval.status === "pending" &&
                approval.details?.runId === run.id,
            )
        : undefined,
  };
}

export function taskActivity(s: Store, id: string) {
  return taskActivityRows(s, id);
}

export function conversationSearch(s: Store, query: Record<string, unknown>) {
  return s.search(
    String(query.q || "").slice(0, 200),
    query.conversationId ? String(query.conversationId) : undefined,
  );
}

export function conversationList(
  core: ConversationViewHost,
  query: Record<string, unknown>,
): unknown[] {
  const s = core.s;
  const q = String(query.q ?? "").trim();
  const ids = q
    ? s
        .search(q, undefined, 200)
        .map((message: Message) => message.conversationId)
    : [];
  return core
    .shell()
    .conversations.filter(
      (conversation) =>
        !!conversation.archived === (query.archived === "true") &&
        (!query.parentId || conversation.parentId === query.parentId) &&
        (!query.projectId || conversation.projectId === query.projectId) &&
        (!q || conversation.title.includes(q) || ids.includes(conversation.id)),
    );
}
