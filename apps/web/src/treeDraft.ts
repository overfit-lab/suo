import type { Node } from "../../../packages/behavior/index.ts";
import {
  operationNames,
  defaultParent,
  parentsFor,
  type Parent,
  type Phase,
} from "../../../packages/contracts/behavior";
import { eventNames } from "../../../packages/contracts/policies";
import { action, type Item } from "./api";

export type Draft = {
  id?: string;
  revision?: number;
  version?: number;
  enabled?: boolean;
  title: string;
  spec: {
    on: string;
    phase: Phase;
    root: Node;
    parent: Parent;
    order: number;
    scope?: { conversationId?: string; workspaceId?: string };
    dedupeBy?: string[];
  };
};
export function saveBranch(chat: string, draft: Draft): Promise<Draft> {
  return action(chat, "rule.save", {
    title: draft.title.trim(),
    id: draft.id,
    expectedRevision: draft.revision,
    spec: draft.spec,
  });
}
export function availableSkills(skills: Item[], chat: string) {
  return skills.filter(
    (row) =>
      row.chat === chat &&
      row.kindName === "program" &&
      row.enabled &&
      row.status === "effective",
  );
}
export function triggerTitle({
  phase,
  on,
}: Pick<Draft["spec"], "phase" | "on">) {
  if (phase === "context") return "准备对话";
  if (phase === "event")
    return Object.hasOwn(eventNames, on) ? eventNames[on] : "自定义事件";
  const operation = Object.hasOwn(operationNames, on) ? operationNames[on] : on;
  return `${phase === "before_action" ? "操作前" : "操作后"} · ${operation}`;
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
      phase === "event"
        ? "message.received"
        : phase === "context"
          ? "message"
          : "task_create",
    dedupeBy: undefined,
  };
}
export function newBranch(
  title: string,
  trigger: Pick<Draft["spec"], "parent" | "phase" | "on">,
  conversationId: string | undefined,
  root: Node,
): Draft {
  return {
    title,
    spec: { ...trigger, scope: { conversationId }, order: 100, root },
  };
}
