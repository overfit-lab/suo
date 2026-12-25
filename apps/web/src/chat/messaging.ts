import type { InfiniteData } from "@tanstack/react-query";
import type { Item, Message } from "../api/api";
import type { DeltaEvent } from "../../../../packages/contracts/events.ts";
import type {
  Feed,
  MessageDraft,
  MessageRequest,
} from "../../../../packages/contracts/http.ts";
import type { ViewId } from "../api/destinations.ts";
import { viewTitle } from "../api/destinations.ts";
import { slashEntries } from "../../../../packages/contracts/commands.ts";

export interface PendingFailure {
  reason: string;
  status: number;
}

export interface PendingMessage {
  clientMessageId: string;
  text: string;
  attachments: Item[];
  replyTo?: Message;
  mode: MessageRequest["mode"];
  createdAt: number;
  state: "sending" | "failed";
  request: MessageRequest;
  failure?: PendingFailure;
}

interface Revisions {
  historyRevision?: number;
}

export function createRequest(
  draft: MessageDraft,
  clientMessageId: string,
  revisions: Revisions,
): MessageRequest {
  return {
    mode: draft.mode,
    text: draft.text,
    attachmentIds: draft.attachments.map((item) => item.id),
    replyTo: draft.replyTo?.id,
    historyRevision: revisions.historyRevision,
    clientMessageId,
  };
}

export function pendingRow(
  pending: PendingMessage,
  conversationId: string,
): Message {
  return {
    id: "pending_" + pending.clientMessageId,
    conversationId,
    seq: 0,
    role: "user",
    text: pending.text,
    created: pending.createdAt,
    source: "web",
    status: pending.state,
    meta: {
      pending: true,
      clientMessageId: pending.clientMessageId,
      files: pending.attachments.map((item) => item.id),
      replyTo: pending.replyTo?.id,
    },
  };
}

export function pendingMessages(
  pending: PendingMessage[],
  messages: Message[],
): PendingMessage[] {
  const confirmed = new Set<string>();
  for (const row of messages) {
    const id = row.meta.clientMessageId;
    if (typeof id === "string") confirmed.add(id);
  }
  return pending.filter((item) => !confirmed.has(item.clientMessageId));
}

export function mergeMessage(
  feed: Feed,
  message: Message,
  runId?: string,
): Feed {
  const live =
    message.status === "running" && runId
      ? (feed.live ?? { id: runId, text: "" })
      : feed.live;
  if (feed.messages.some((row) => row.id === message.id)) {
    return live === feed.live ? feed : { ...feed, live };
  }
  const clientMessageId = message.meta.clientMessageId;
  if (
    typeof clientMessageId === "string" &&
    feed.messages.some((row) => row.meta.clientMessageId === clientMessageId)
  ) {
    return live === feed.live ? feed : { ...feed, live };
  }
  return {
    ...feed,
    live,
    messages: [...feed.messages, message].sort(
      (left, right) => left.seq - right.seq,
    ),
  };
}

export type FeedPages = InfiniteData<Feed, number | undefined>;

export function updateLatestFeed(
  data: FeedPages | undefined,
  updater: (feed: Feed) => Feed,
): FeedPages | undefined {
  const head = data?.pages[0];
  if (!data || !head) return data;
  const next = updater(head);
  if (next === head) return data;
  return { ...data, pages: [next, ...data.pages.slice(1)] };
}

export function applyDelta(
  feed: Feed | undefined,
  delta: Omit<DeltaEvent, "conversationId">,
): Feed | undefined {
  if (!feed) return feed;
  const previous =
    feed.live?.id === delta.id ? feed.live : { id: delta.id, text: "" };
  if (delta.offset > previous.text.length) return;
  if (delta.offset < previous.text.length) return feed;
  const live = { ...previous, text: previous.text + delta.delta };
  if (delta.part) {
    live.parts = [...(previous.parts ?? []), delta.part];
    live.afterSeq = delta.part.afterSeq;
  }
  return { ...feed, live };
}

export interface SlashPage {
  view: ViewId;
  section?: string;
  label: string;
}

export interface SlashSuggestion {
  command: string;
  label: string;
  view?: ViewId;
  section?: string;
  parameters?: string;
}

const slashTargets: { command: string; view: ViewId; section?: string; label?: string }[] = [
  { command: "/task list", view: "tasks" },
  { command: "/schedule list", view: "calendar" },
  { command: "/search", view: "search" },
  { command: "/files", view: "files" },
  { command: "/memory list", view: "memory" },
  { command: "/rule list", view: "tree" },
  { command: "/project list", view: "settings", section: "projects", label: "项目" },
  { command: "/settings", view: "settings" },
];

export const slashPages = new Map<string, SlashPage>(
  slashTargets.map(({ command, view, section, label }) => [
    command,
    { view, section, label: label || viewTitle(view) },
  ]),
);

export function commandTarget(
  command: string,
): { view: ViewId; section?: string } | undefined {
  const page = slashPages.get(command);
  if (
    command === "/project" ||
    (page?.view === "settings" && page.section === "projects")
  )
    return { view: "settings", section: "projects" };
  if (page) return { view: page.view, section: page.section };
  if (command === "/advanced") return { view: "advanced" };
}

export const slashSuggestions: SlashSuggestion[] = (() => {
  const items: SlashSuggestion[] = slashTargets.map(
    ({ command, view, section, label }) => ({
      command,
      view,
      section,
      label: label || viewTitle(view),
    }),
  );
  const seen = new Set(items.map((item) => item.command));
  for (const [name, parameters, description] of slashEntries("web")) {
    if (seen.has(name)) continue;
    seen.add(name);
    items.push({
      command: name,
      label: parameters ? `${description}（${parameters}）` : description,
      parameters,
    });
  }
  return items;
})();
