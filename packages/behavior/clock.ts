import type { BehaviorHost } from "./types.ts";
import { eventFacts } from "../events/index.ts";
import type { Cycle } from "./execute.ts";
import { program } from "./program.ts";

const activeTicks = new WeakMap<BehaviorHost, Map<string, Set<string>>>();

export async function clockTick(
  work: BehaviorHost,
  now: number,
  cycle?: Cycle,
  conversationId = "main",
) {
  const active = activeTicks.get(work) ?? new Map<string, Set<string>>();
  const inFlight = active.get(conversationId) ?? new Set<string>();
  const exclude = new Set([...inFlight, ...(cycle?.exclude ?? [])]);
  const input = eventFacts(work, conversationId, {
    kind: "clock.tick",
    id: `tick_${now}`,
    source: "clock",
    occurredAt: now,
  });
  const facts = { ...input, ...(cycle?.facts ?? {}) };
  const plan = program(
    work.tree,
    "event",
    "clock.tick",
    conversationId,
    facts,
    false,
    exclude,
  );
  plan.run.tick();
  if (!plan.run.frames.get("root")?.claimed) return false;

  const claimed: string[] = [];
  for (const [id, entry] of plan.entries) {
    if (id === "root" || entry.mount) continue;
    const frame = plan.run.frames.get(id);
    if (!frame?.claimed) continue;
    const parent = plan.entries.get(plan.run.parents.get(id) ?? "");
    if (entry.rule || parent?.mount) claimed.push(id);
  }
  activeTicks.set(work, active);
  active.set(conversationId, inFlight);
  for (const id of claimed) inFlight.add(id);

  const release = () => {
    for (const id of claimed) inFlight.delete(id);
    if (!inFlight.size) active.delete(conversationId);
  };
  const wrapped: Cycle = {
    ...cycle,
    controller: cycle?.controller ?? new AbortController(),
    facts: cycle?.facts ?? {},
    precomputedFacts: facts,
    exclude,
    actions: cycle?.actions ?? {},
  };
  const started = Promise.withResolvers<void>();
  const finished = work
    .fire(
      conversationId,
      input.event,
      "event",
      undefined,
      started.resolve,
      undefined,
      wrapped,
    )
    .finally(release);
  void finished.catch((error) => console.error(error));
  await Promise.race([started.promise, finished]);
  return true;
}
