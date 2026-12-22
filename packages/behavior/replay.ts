import { isDeepStrictEqual } from "node:util";
import type { Item } from "../contracts/index.ts";
import { digest, type Store } from "../storage/index.ts";
import { dedupeKey } from "../events/index.ts";
import {
  ruleSchema,
  validateTree,
  type Node,
  type Facts,
} from "./evaluator.ts";
import { normalizeSkillNodes, validateSkills } from "./skillNodes.ts";
import { rootOf, type Definition } from "./root.ts";
import { evaluation } from "./program.ts";

function comparable(value: unknown) {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (key === "leafId" ? undefined : v)),
  );
}
function proposal(s: Store, definition: unknown, id?: string) {
  const spec = ruleSchema.parse(definition);
  validateTree(spec.root as Node, spec.phase);
  normalizeSkillNodes(s, spec.root as Node);
  validateSkills(s, spec.root as Node);
  const rows = s.all("rule");
  const old = id
    ? s.need(id, "rule")
    : (rows.find((row) => isDeepStrictEqual(row.spec, spec)) ??
      rows.find((row) =>
        isDeepStrictEqual(comparable(row.spec), comparable(spec)),
      ));
  const candidate = {
    created: Number.MAX_SAFE_INTEGER,
    version: 1,
    enabled: true,
    id: "preview",
    ...old,
    ...(old && !isDeepStrictEqual(comparable(old.spec), comparable(spec))
      ? { version: old.version + 1 }
      : {}),
    spec,
  } as Item;
  const before = rootOf(s, rows);
  const after = rootOf(s, [
    ...rows.filter((row) => row.id !== candidate.id),
    candidate,
  ]);
  return { before, after, spec, id: candidate.id };
}
function simulate(
  s: Store,
  definition: Definition,
  conversationId: string,
  facts: Facts,
  phase: string,
  on: string,
  cooldowns?: Record<string, number>,
) {
  const { run } = evaluation(
    s,
    definition,
    phase,
    on,
    conversationId,
    facts,
    cooldowns,
  );
  run.options.clock = () => facts.now ?? Date.now();
  run.tick();
  if (cooldowns) Object.assign(cooldowns, run.touched);
  return run;
}
function effects(run: ReturnType<typeof simulate>) {
  return [...run.frames].flatMap(([path, frame]) =>
    frame.action ? [{ path, action: comparable(frame.action) }] : [],
  );
}
export function preview(
  s: Store,
  conversationId: string,
  definition: unknown,
  facts: Facts,
  ruleId?: string,
) {
  const { before, after, spec, id } = proposal(s, definition, ruleId);
  const evaluate = (tree: Definition) =>
    simulate(s, tree, conversationId, facts, spec.phase, spec.on);
  const current = evaluate(before);
  const next = evaluate(after);
  const result = next.frames.has(id)
    ? next.preview(id)
    : { status: "failure", plan: [] };
  return {
    ...result,
    trace: next.trace(),
    before: current.trace(),
    changed: !isDeepStrictEqual(effects(current), effects(next)),
  };
}
export function replay(
  s: Store,
  conversationId: string,
  definition: unknown,
  ruleId?: string,
) {
  const { before, after, spec, id } = proposal(s, definition, ruleId);
  const rows = s.decisions(conversationId, spec.on, spec.phase);
  const seen = new Set<string>();
  const previous = {},
    proposed = {};
  let total = 0,
    matched = 0,
    unknown = 0,
    agreed = 0;
  for (const row of rows) {
    const facts = structuredClone(row.facts);
    if (facts.remaining === null) facts.remaining = Infinity;
    const event = facts.event;
    if (event.messageId) {
      const msg = s.findMessage(event.messageId);
      if (!msg || msg.meta.suppressed) continue;
      event.text = msg.text;
    }
    total++;
    const current = simulate(
      s,
      before,
      conversationId,
      facts,
      spec.phase,
      spec.on,
      previous,
    );
    const next = simulate(
      s,
      after,
      conversationId,
      facts,
      spec.phase,
      spec.on,
      proposed,
    );
    const frame = next.frames.get(id);
    if (!frame || frame.skipped) continue;
    if (frame.missing) {
      unknown++;
      continue;
    }
    const key = digest(dedupeKey(spec.dedupeBy, facts));
    if (seen.has(key) || frame.status !== "success" || !frame.claimed) continue;
    matched++;
    seen.add(key);
    if (isDeepStrictEqual(effects(current), effects(next))) agreed++;
  }
  return { total, matched, unknown, agreed };
}
