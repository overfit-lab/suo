import { isUserSource, type Item } from "../contracts/index.ts";
import type { Authority } from "../contracts/capability.ts";
import { ensure, type Store } from "../storage/index.ts";

export function sourceAuthority(
  s: Store,
  conversationId: string,
  source?: string,
): Authority {
  const conversation = s.need(conversationId, "conversation");
  if (conversation.visibility === "shared") return "other";
  if (!source) return "owner";
  const message = s.msg(source);
  if (message.conversationId !== conversationId) return "other";
  if (isUserSource(message.source)) return "owner";
  return ["automation", "delegate", "worker", "system"].includes(message.source)
    ? "own"
    : "other";
}

export function runAuthority(
  s: Store,
  conversationId: string,
  runId?: string,
): Authority {
  const run = runId ? s.get(runId) : undefined;
  if (run?.authority) return run.authority as Authority;
  return sourceAuthority(s, conversationId, run?.source);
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
