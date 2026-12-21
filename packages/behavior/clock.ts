import type { Life } from "../core/life.ts";
import { eventFacts } from "../events/index.ts";
import type { Cycle } from "./execute.ts";
import { program } from "./program.ts";

const activeTicks = new WeakMap<Life, Set<string>>();

function runningFor(work: Life) {
  let active = activeTicks.get(work);
  if (!active) {
    active = new Set();
    activeTicks.set(work, active);
  }
  return active;
}

export async function clockTick(work: Life, now: number, cycle?: Cycle) {
  const inFlight = runningFor(work);
  const input = eventFacts(work, "main", {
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
    "main",
    facts,
    false,
    inFlight,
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
  const exclude = new Set(inFlight);
  for (const id of claimed) inFlight.add(id);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const id of claimed) inFlight.delete(id);
  };
  const wrapped: Cycle = {
    controller: cycle?.controller ?? new AbortController(),
    facts: cycle?.facts ?? {},
    exclude,
    actions: cycle?.actions ?? {},
    finish(failure) {
      release();
      cycle?.finish?.(failure);
    },
  };
  const started = Promise.withResolvers<void>();
  const finished = work
    .fire(
      "main",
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
