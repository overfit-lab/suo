import type { Message } from "../../../../packages/contracts/index.ts";
import type { LiveReply } from "../../../../packages/contracts/http.ts";
import {
  replySeparator,
  type ReplyPart,
} from "../../../../packages/contracts/events.ts";

interface TimelineRow {
  key: string;
  afterSeq: number;
  created: number;
  text: string;
  message?: Message;
  live?: LiveReply;
}

function splitReply(
  id: string,
  text: string,
  parts: ReplyPart[],
): TimelineRow[] {
  return parts.map((part, index) => ({
    ...part,
    key: `${id}:${part.offset}`,
    text: text.slice(
      part.offset + (part.offset ? replySeparator.length : 0),
      parts[index + 1]?.offset,
    ),
  }));
}

export function chatTimeline(messages: Message[], live?: LiveReply | null) {
  const rows: TimelineRow[] = [];
  let settled = false;
  for (const message of messages) {
    const { id, seq, text, created, meta } = message;
    if (message.role !== "user" && live && meta.runId === live.id)
      settled = true;
    if (message.role !== "user" && meta.parts?.length) {
      const parts = splitReply(
        meta.runId,
        (meta.replyPrefix ?? "") + text,
        meta.parts,
      );
      parts.at(-1)!.message = message;
      rows.push(...parts);
    } else {
      rows.push({
        key: id,
        afterSeq: meta.pending ? Infinity : seq,
        text,
        created,
        message,
      });
    }
  }
  if (live && !settled) {
    const parts = splitReply(live.id, live.text, live.parts ?? []);
    const last = parts.at(-1);
    if (last && last.afterSeq >= (live.afterSeq ?? 0)) last.live = live;
    else
      rows.push({
        key: live.id,
        afterSeq: live.afterSeq ?? Infinity,
        text: last ? "" : live.text,
        created: Date.now(),
        live,
      });
    rows.push(...parts);
  }
  return rows.sort((left, right) => left.afterSeq - right.afterSeq);
}
