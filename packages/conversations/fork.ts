import type { Item } from "../contracts/index.ts";
import type { CreateConversationInput } from "../contracts/conversation.ts";
import { ensure, message, type Store } from "../storage/index.ts";
import { excerpt } from "../context/excerpt.ts";
import { timelineEnd, timelineVersion, journalLimits } from "../context/timeline.ts";

export function forkPoint(
  store: Store,
  parent: Item,
  source: NonNullable<CreateConversationInput["forkFrom"]>,
) {
  ensure(!parent.archived, "请先恢复来源对话", 409);
  const { throughSeq, messageIds } = source;
  if (throughSeq)
    ensure(
      throughSeq > (parent.contextStart ?? 0) && throughSeq <= parent.lastSeq,
      "请选择有效的分叉位置",
    );
  if (messageIds)
    for (const id of messageIds) {
      const row = store.msg(id);
      ensure(
        row.conversationId === parent.id &&
          row.seq > (parent.contextStart ?? 0) &&
          row.status === "done" &&
          !row.meta.suppressed &&
          !row.meta.error,
        "请选择来源对话中已完成的消息",
        409,
      );
    }
  if (!throughSeq && !messageIds) return;
  return {
    throughSeq,
    messageIds,
    position: timelineEnd(store, parent.id),
    after: parent.contextAfter ?? 0,
  };
}

export function forkContext(store: Store, conversation: Item) {
  const point = conversation.forkPoint;
  if (!conversation.parentId || !point || conversation.contextAfter) return;
  const parent = store.get(conversation.parentId);
  if (
    !parent ||
    parent.projectId !== conversation.projectId ||
    parent.visibility !== conversation.visibility
  )
    return;
  const lines: string[] = [];
  const visited = new Set<string>();
  let remaining = 32000;
  let child: Item | undefined = conversation;
  while (
    child?.forkPoint &&
    child.parentId &&
    remaining > 0 &&
    !visited.has(child.id)
  ) {
    visited.add(child.id);
    const { throughSeq, messageIds, position, after } = child.forkPoint;
    const source: Item | undefined = store.get(child.parentId);
    if (
      !source ||
      source.projectId !== conversation.projectId ||
      source.visibility !== conversation.visibility
    )
      break;
    const rows = store.db
      .prepare(
        `SELECT m.* FROM timeline t JOIN messages m ON m.id=t.message
      WHERE t.conversation=? AND t.position<=? AND t.position>? AND m.seq<=?
      AND coalesce(json_extract(m.meta,'$.error'),0)=0 AND coalesce(json_extract(m.meta,'$.command'),0)=0
      AND (? IS NULL OR m.id IN (SELECT value FROM json_each(?))) ORDER BY t.position DESC LIMIT ?`,
      )
      .iterate(
        source.id,
        position,
        after,
        throughSeq ?? Number.MAX_SAFE_INTEGER,
        messageIds ? 1 : null,
        JSON.stringify(messageIds ?? []),
        journalLimits.rows,
      );
    for (const raw of rows) {
      const row = message(raw);
      const line = excerpt(
        `[${row.role}] ${row.text}`,
        Math.min(remaining, 8000),
      );
      lines.push(line);
      remaining -= line.length + 2;
      if (remaining <= 0) break;
    }
    if (messageIds || after) break;
    child = source;
  }
  return {
    sourceConversationId: parent.id,
    sourceTitle: parent.title,
    throughSeq: point.throughSeq,
    text: lines.reverse().join("\n\n"),
  };
}

/** Fast revision token for a conversation's fork lineage without loading messages. */
export function forkRevision(store: Store, conversation: Item): string {
  if (
    !conversation.parentId ||
    !conversation.forkPoint ||
    conversation.contextAfter
  )
    return "";
  const parts: string[] = [];
  const visited = new Set<string>();
  let child: Item | undefined = conversation;
  while (child?.forkPoint && child.parentId && !visited.has(child.id)) {
    visited.add(child.id);
    const { throughSeq, messageIds, position, after } = child.forkPoint;
    const source: Item | undefined = store.get(child.parentId);
    if (
      !source ||
      source.projectId !== conversation.projectId ||
      source.visibility !== conversation.visibility
    ) {
      parts.push("missing");
      break;
    }
    parts.push(
      `${source.id}:${position}:${after}:${throughSeq ?? ""}:${messageIds?.join(",") ?? ""}:${timelineVersion(store, source.id)}`,
    );
    if (messageIds || after) break;
    child = source;
  }
  return parts.join("|");
}
