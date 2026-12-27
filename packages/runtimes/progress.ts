import { basename } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { toolNames } from "../contracts/toolNames.ts";
import { operationSpec } from "../contracts/operations.ts";
import { type Store, uid } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";

export type ProgressUpdate = Extract<
  SessionUpdate,
  { sessionUpdate: "plan" | "tool_call" | "tool_call_update" }
>;

// Keep presentation details separate from model receipts. Command summaries
// help the owner audit actions, while search queries and arbitrary output stay private.
const maxCommand = 16000;
function fileLabel(path: unknown) {
  if (typeof path !== "string") return;
  const name = basename(path.replaceAll("\\", "/")).replace(/[\x00-\x1f]/g, "");
  return name && name !== "." ? name.slice(-100) : undefined;
}
function commandSummary(command: unknown) {
  if (typeof command !== "string") return;
  const normalized = command.replace(/\s+/g, " ").trim();
  if (!normalized) return;
  return normalized.length > 160
    ? normalized.slice(0, 159) + "…"
    : normalized;
}
export function commandOf(name: string, args: Record<string, unknown>) {
  if (!operationSpec(name)?.shell || typeof args.command !== "string") return;
  const command = args.command.slice(0, maxCommand);
  return command.trim() ? command : undefined;
}
function nativeCommand(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const input = raw as Record<string, unknown>;
  const value = input.command ?? input.cmd;
  if (typeof value !== "string" || !value.trim()) return;
  return value.slice(0, maxCommand);
}
export function subjectOf(
  s: Store,
  name: string,
  args: Record<string, unknown>,
  output?: unknown,
) {
  if (operationSpec(name)?.shell) return commandSummary(args.command);
  if (["read", "edit", "write", "ls", "find", "grep"].includes(name))
    return fileLabel(args.path);
  if (name === "react" && typeof args.emoji === "string") return args.emoji;
  if (name === "artifact_get" && typeof args.id === "string")
    return s.get(args.id)?.title;
  if (name === "skill_run" && typeof args.id === "string")
    return s.get(args.id)?.title;
  if (name === "web_fetch" || name === "web_search") {
    const results = Array.isArray(output) ? output : [output];
    const domains = results.flatMap((row) => {
      const url = typeof row?.url === "string" && URL.parse(row.url);
      return url && ["https:", "http:"].includes(url.protocol)
        ? [url.hostname]
        : [];
    });
    return [...new Set(domains)].slice(0, 3).join("、") || undefined;
  }
}

// ACP also reports operations performed by the external assistant itself.
// Mirror only public plan entries and structured categories. Operations
// handled by Suo have their own authoritative receipts.
export function externalProgress(s: Store, run: Item) {
  const entries = new Map<string, Item | null>();
  const { prefix } = toolNames(false);
  return (event: ProgressUpdate) => {
    if (s.get(run.id)?.status !== "running") return;
    if (event.sessionUpdate === "plan") {
      const plan = event.entries.slice(0, 60).map(({ content, status }) => ({
        text: content.slice(0, 300),
        status,
      }));
      s.patch(run.id, { plan });
      return;
    }
    const id = event.toolCallId;
    const previous = entries.get(id);
    if (previous === null) return;
    if (
      !previous &&
      (event.kind === "think" ||
        [event.name, event.title].some(
          (value) =>
            value?.startsWith(prefix) || value?.startsWith("mcp__suo__"),
        ))
    ) {
      entries.set(id, null);
      return;
    }
    if (!previous && entries.size >= 500) return;
    const status =
      event.status === "in_progress"
        ? "running"
        : (event.status ?? previous?.status ?? "pending");
    const title = event.kind ?? previous?.title ?? "other";
    const command =
      title === "execute"
        ? (nativeCommand(event.rawInput) ??
          (typeof previous?.command === "string"
            ? previous.command
            : undefined))
        : undefined;
    const subject = event.locations
      ? fileLabel(event.locations[0]?.path)
      : (previous?.subject ?? (command ? commandSummary(command) : undefined));
    if (
      previous &&
      previous.status === status &&
      previous.subject === subject &&
      previous.title === title &&
      previous.command === command
    )
      return;
    entries.set(
      id,
      s.put(
        "native_step",
        {
          conversationId: run.conversationId,
          runId: run.id,
          title,
          status,
          subject,
          ...(command ? { command } : {}),
        },
        previous?.id ?? uid("step"),
      ),
    );
  };
}
