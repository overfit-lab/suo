import {
  defaultOnForPhase,
  defaultParent,
  isPhaseId,
  type ContextKind,
  type Parent,
  type Phase,
} from "../../../packages/contracts/behavior.ts";
import type { Limits, Threshold } from "../../../packages/contracts/learning.ts";
import type { Guard } from "../../../packages/contracts/tree.ts";
import { at } from "./treeEdits.ts";
import { triggerOf } from "./treeConditions.ts";
import type { Model, TreeItem } from "./treeModel.ts";

export type SimulationProbe = {
  phase: Phase | "approval";
  on: string;
  text: string;
  contextKind: ContextKind;
  permission: string;
  shared: boolean;
  facts: Record<string, unknown>;
};

function setPath(target: Record<string, any>, path: string, value: unknown) {
  const parts = path.split(".");
  let cur = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!cur[key] || typeof cur[key] !== "object" || Array.isArray(cur[key]))
      cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

function resolveRef(ref: string, limits: Limits, now: number): unknown {
  if (ref === "now") return now;
  if (ref.startsWith("limits.")) {
    const key = ref.slice(7) as Threshold;
    if (Object.hasOwn(limits, key)) return limits[key];
  }
  return 1;
}

function sampleExists(path: string): unknown {
  switch (path) {
    case "event.notice":
      return { title: "示例提醒", body: "示例内容" };
    case "event.chatMessage":
      return "示例消息";
    case "event.taskReport":
      return [{ id: "task_sample", attempt: 1, status: "completed" }];
    default:
      return true;
  }
}

function applyGuard(
  guard: Guard,
  facts: Record<string, any>,
  limits: Limits,
  now: number,
) {
  if ("all" in guard) {
    for (const child of guard.all) applyGuard(child, facts, limits, now);
    return;
  }
  if ("any" in guard) {
    if (guard.any.length) applyGuard(guard.any[0], facts, limits, now);
    return;
  }
  if ("not" in guard) {
    const inner = guard.not;
    if ("path" in inner && inner.op === "eq" && typeof inner.value === "boolean")
      setPath(facts, inner.path, !inner.value);
    return;
  }
  const { path, op, ref, value } = guard;
  if (path.startsWith("results.")) return;
  const right = ref ? resolveRef(ref, limits, now) : value;
  switch (op) {
    case "exists":
      setPath(facts, path, sampleExists(path));
      break;
    case "eq":
      setPath(facts, path, right);
      break;
    case "ne":
      if (path === "event.kind") break;
      setPath(
        facts,
        path,
        typeof right === "boolean"
          ? !right
          : typeof right === "number"
            ? right + 1
            : right === ""
              ? "示例内容"
              : "other",
      );
      break;
    case "in":
      if (Array.isArray(right) && right.length) setPath(facts, path, right[0]);
      break;
    case "contains":
      setPath(facts, path, String(right ?? "示例"));
      break;
    case "gt":
      setPath(facts, path, Number(right ?? 0) + 1);
      break;
    case "gte":
      setPath(facts, path, Number(right ?? 0));
      break;
    case "lt":
      setPath(facts, path, Number(right ?? 0) - 1);
      break;
    case "lte":
      setPath(facts, path, Number(right ?? 0));
      break;
  }
}

function inferEventName(facts: Record<string, any>) {
  if (facts.event?.taskReport) return "task.completed";
  if (
    facts.event?.scheduleId ||
    facts.event?.repeat ||
    facts.event?.note ||
    facts.event?.notice ||
    facts.event?.chatMessage
  )
    return "schedule.due";
  return "message.received";
}

function defaultPhaseFor(parent: Parent): Phase {
  return (
    (Object.keys(defaultParent) as Phase[]).find(
      (key) => defaultParent[key] === parent,
    ) ?? "event"
  );
}

export function deriveProbeForItem(
  model: Pick<Model, "byId">,
  item: TreeItem | undefined,
  limits: Limits,
  now = Date.now(),
): SimulationProbe {
  const defaultPhase =
    item?.draft?.spec.phase ?? defaultPhaseFor(item?.group ?? "root");
  const defaultOn =
    item?.draft?.spec.on ?? defaultOnForPhase[defaultPhase];
  const trail: TreeItem[] = [];
  for (let id = item?.id; id; id = model.byId.get(id)?.parent) {
    const node = model.byId.get(id);
    if (node) trail.push(node);
  }
  const { phase: inheritedPhase, on: inheritedOn } = triggerOf(trail);
  const phase: Phase | "approval" =
    inheritedPhase === "approval"
      ? "approval"
      : inheritedPhase && isPhaseId(inheritedPhase)
        ? inheritedPhase
        : defaultPhase;
  const facts: Record<string, any> = {};
  for (let i = trail.length - 1; i >= 0; i--) {
    const current = trail[i];
    const raw = current.draft
      ? at(current.draft.spec.root, current.path!)
      : current.entry;
    if (current.requires) applyGuard(current.requires, facts, limits, now);
    if (raw?.when) applyGuard(raw.when, facts, limits, now);
    if (raw?.type === "condition" && raw.path && raw.op)
      applyGuard(
        { path: raw.path, op: raw.op, value: raw.value, ref: raw.ref },
        facts,
        limits,
        now,
      );
    if (i > 0 && current.type === "sequence") {
      const child = trail[i - 1];
      const idx = current.children?.findIndex((n) => n.id === child.id) ?? -1;
      for (let j = 0; j < idx; j++) {
        const sibling = current.children![j];
        const sNode = sibling.draft
          ? at(sibling.draft.spec.root, sibling.path!)
          : sibling.entry;
        if (sNode?.type === "condition" && sNode.path && sNode.op)
          applyGuard(
            {
              path: sNode.path,
              op: sNode.op,
              value: sNode.value,
              ref: sNode.ref,
            },
            facts,
            limits,
            now,
          );
      }
    }
  }
  const on =
    inheritedOn ??
    (phase === "approval"
      ? "native"
      : phase === "event"
        ? inferEventName(facts)
        : phase === defaultPhase
          ? defaultOn
          : defaultOnForPhase[phase]);
  const text = typeof facts.event?.text === "string" ? facts.event.text : "";
  if (facts.event?.text !== undefined) delete facts.event.text;
  const contextKind = (facts.context?.kind ?? "conversation") as ContextKind;
  if (facts.context && Object.keys(facts.context).length <= 1)
    delete facts.context;
  const permission =
    typeof facts.conversation?.permission === "string"
      ? facts.conversation.permission
      : "";
  const shared = facts.conversation?.visibility === "shared";
  if (facts.conversation) {
    delete facts.conversation.permission;
    delete facts.conversation.visibility;
    if (!Object.keys(facts.conversation).length) delete facts.conversation;
  }
  if (facts.event && !Object.keys(facts.event).length) delete facts.event;
  return { phase, on, text, contextKind, permission, shared, facts };
}
