import {
  defaultOnForPhase,
  defaultParent,
  parentsFor,
  type Parent,
  type Phase,
} from "../../../../packages/contracts/behavior.ts";

export const defaultPhaseForParent: Record<Parent, Phase> = {
  root: "event",
  safety: "before_action",
  context_assembly: "context",
  dispatch: "event",
  self_maintenance: "event",
};

export function triggerDefaults(
  parent: Parent,
  phase: Phase = defaultPhaseForParent[parent],
) {
  return {
    parent: parentsFor(phase).includes(parent) ? parent : defaultParent[phase],
    phase,
    on:
      phase === "event" && parent === "self_maintenance"
        ? "clock.tick"
        : defaultOnForPhase[phase],
    dedupeBy: undefined,
  };
}
