import { isUserSource, type Item } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";

export type Authority = "owner" | "own" | "other";

// Only the host assigns message sources. A delegated call keeps its initiating source.
export function sourceAuthority(
  s: Store,
  chat: string,
  source?: string,
): Authority {
  if (s.need(chat, "chat").shared) return "other";
  if (!source) return "owner"; // Direct owner actions (CLI, web and local calls).
  const message = s.msg(source);
  if (message.chat !== chat) return "other";
  if (isUserSource(message.source)) return "owner";
  return ["automation", "delegate", "worker", "system"].includes(message.source)
    ? "own"
    : "other";
}
export function runAuthority(
  s: Store,
  chat: string,
  runId?: string,
  taskId?: string,
): Authority {
  if (s.need(chat, "chat").shared) return "other";
  if (taskId) return s.need(taskId, "task").authority ?? "own";
  const run = runId ? s.get(runId) : undefined;
  return sourceAuthority(s, chat, run?.messageId);
}
export function requireAuthority(
  level: Authority,
  project: Item | undefined,
  effect?: string,
) {
  if (!effect) return;
  ensure(level !== "other", "Ask the owner to start project operations", 403);
  ensure(
    effect !== "credentials" || level === "owner",
    "Credential access requires the owner to start the request",
    403,
  );
  if (level === "own" && project)
    ensure(
      project.proactive === "do" ||
        (project.proactive === "learn" && effect === "read"),
      "Check the project proactive policy",
      403,
    );
}
