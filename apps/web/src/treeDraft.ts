import type { Node } from "../../../packages/behavior/index.ts";
import {
  defaultOnForPhase,
  defaultParent,
  parentsFor,
  type Parent,
  type Phase,
} from "../../../packages/contracts/behavior";
import { action, type Item } from "./api";

export const LIFE_CHAT = "main";

export type Draft = {
  id?: string;
  revision?: number;
  version?: number;
  enabled?: boolean;
  disabledReason?: string;
  title: string;
  spec: {
    on: string;
    phase: Phase;
    root: Node;
    parent: Parent;
    order: number;
    scope?: { conversationId?: string; projectId?: string };
    dedupeBy?: string[];
  };
};

export function saveBranch(draft: Draft): Promise<Draft> {
  return action(LIFE_CHAT, "rule.save", {
    title: draft.title.trim(),
    id: draft.id,
    expectedRevision: draft.revision,
    spec: draft.spec,
  });
}

export function availableSkills(skills: Item[]) {
  return skills.filter(
    (row) =>
      row.kindName === "program" && row.enabled && row.status === "effective",
  );
}

export function triggerDefaults(
  parent: Parent,
  phase: Phase = (Object.keys(defaultParent) as Phase[]).find(
    (key) => defaultParent[key] === parent,
  ) ?? "event",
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

export function newBranch(
  title: string,
  trigger: Pick<Draft["spec"], "parent" | "phase" | "on">,
  root: Node,
  conversationId?: string,
): Draft {
  return {
    title,
    spec: {
      ...trigger,
      scope: conversationId ? { conversationId } : {},
      order: 100,
      root,
    },
  };
}
