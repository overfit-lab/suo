import { z } from "zod";
import { blackboard } from "../autonomy/index.ts";
import { learningFacts } from "../learning/schedule.ts";
import { phaseIds } from "../contracts/behavior.ts";
import { program } from "../behavior/program.ts";
import {
  ruleSchema,
  validateTree,
  type Node,
} from "../behavior/evaluator.ts";
import { validateSkills } from "../behavior/skillNodes.ts";
import type { Suo } from "./index.ts";

const simulateInput = z.object({
  conversationId: z.string(),
  phase: z.enum([...phaseIds, "approval"]),
  on: z.string().min(1),
  facts: z.record(z.string(), z.unknown()),
});

export function simulateTree(core: Suo, input: unknown) {
  const { conversationId, phase, on, facts } = simulateInput.parse(input);
  const now = typeof facts.now === "number" ? facts.now : Date.now();
  const defaults =
    phase === "event" && on === "clock.tick"
      ? learningFacts(core, now, conversationId)
      : {};
  const { run } = program(
    core.tree,
    phase,
    on,
    conversationId,
    {
      ...blackboard(
        core.s,
        conversationId,
        now,
        core.live.has(conversationId),
      ),
      ...defaults,
      ...facts,
    },
    false,
  );
  run.tick();
  return run.trace().map(({ path, status, missing }) => ({
    path,
    status: missing ? "unknown" : status,
    text: run.frames.get(path)?.action?.text,
  }));
}

const importInput = z.object({
  branches: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        spec: ruleSchema,
      }),
    )
    .min(1),
});

export function previewImport(core: Suo, input: unknown) {
  const { branches } = importInput.parse(input);
  return branches.map(({ title, spec }) => {
    validateTree(spec.root as Node, spec.phase);
    validateSkills(core.s, spec.root as Node);
    return { title, spec };
  });
}
