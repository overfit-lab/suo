import type { Node } from "../../../../packages/behavior/index.ts";
import { action, type Item } from "../api/api";
import type { Parent, Phase } from "../../../../packages/contracts/behavior.ts";

export const LIFE_CONVERSATION = "main";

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
    dedupeBy?: string[];
  };
};

export function saveBranch(draft: Draft): Promise<Draft> {
  return action(LIFE_CONVERSATION, "rule.save", {
    title: draft.title.trim(),
    id: draft.id,
    expectedRevision: draft.revision,
    spec: draft.spec,
  });
}

export function newBranch(
  title: string,
  trigger: Pick<Draft["spec"], "parent" | "phase" | "on">,
  root: Node,
): Draft {
  return {
    title,
    spec: {
      ...trigger,
      order: 100,
      root,
    },
  };
}
