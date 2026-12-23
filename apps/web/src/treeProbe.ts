import {
  approvalTypeIds,
  contextKindIds,
  defaultOnForPhase,
  eventIds,
  isPhaseId,
  operationIds,
  type ContextKind,
  type Phase,
} from "../../../packages/contracts/behavior.ts";
import {
  repeats,
  scheduleKinds,
} from "../../../packages/contracts/calendar.ts";
import {
  conversationKinds,
  conversationVisibility,
  workspaceModes,
} from "../../../packages/contracts/conversation.ts";
import { permissions } from "../../../packages/contracts/permissions.ts";
import { proactiveIds } from "../../../packages/contracts/settings.ts";
import { comparisonIds } from "../../../packages/contracts/tree.ts";
import { factKind, factSpec } from "../../../packages/contracts/facts.ts";
import { thresholdIds, type Limits } from "../../../packages/contracts/learning.ts";
import type { Guard } from "../../../packages/contracts/tree.ts";
import { at } from "./treeEdits.ts";
import { triggerOf } from "./treeConditions.ts";
import { triggerDefaults } from "./treeTriggers.ts";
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

type Facts = Record<string, any>;

function setPath(target: Facts, path: string, value: unknown) {
  const parts = path.split(".");
  let cur: Record<string, any> = target;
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
    const key = ref.slice(7);
    const threshold = thresholdIds.find((id) => id === key);
    if (threshold) return limits[threshold];
  }
  return 1;
}

function sampleChoice(path: string): string {
  switch (factSpec(path)?.optionSource) {
    case "scheduleKind":
      return scheduleKinds[0];
    case "repeat":
      return repeats[0];
    case "eventKind":
      return eventIds[0];
    case "conversationKind":
      return conversationKinds[0];
    case "workspaceMode":
      return workspaceModes[0];
    case "visibility":
      return conversationVisibility[0];
    case "contextKind":
      return contextKindIds[0];
    case "permission":
      return permissions[0].value;
    case "proactive":
      return proactiveIds[0];
    case "operation":
      return operationIds[0];
    case "approvalType":
      return approvalTypeIds[0];
    case "comparison":
      return comparisonIds[0];
    default:
      return "示例";
  }
}

function sampleValue(path: string): unknown {
  switch (factKind(path)) {
    case "boolean":
      return true;
    case "number":
      return 0;
    case "choice":
      return sampleChoice(path);
    case "string":
      return "示例内容";
  }
}

function setDifferent(target: Facts, path: string, right: unknown) {
  if (path === "event.kind") return;
  switch (factKind(path)) {
    case "boolean":
      setPath(target, path, typeof right === "boolean" ? !right : true);
      break;
    case "number":
      setPath(target, path, (typeof right === "number" ? right : 0) + 1);
      break;
    default:
      setPath(
        target,
        path,
        typeof right === "string" && right !== "" && right !== "示例内容"
          ? "示例内容"
          : "其他",
      );
  }
}

function sampleGuardFacts(
  guard: Guard,
  facts: Facts,
  limits: Limits,
  now: number,
) {
  if ("all" in guard) {
    for (const child of guard.all) sampleGuardFacts(child, facts, limits, now);
    return;
  }
  if ("any" in guard) {
    if (guard.any.length) sampleGuardFacts(guard.any[0], facts, limits, now);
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
      setPath(facts, path, sampleValue(path));
      break;
    case "eq":
      setPath(facts, path, right);
      break;
    case "ne":
      setDifferent(facts, path, right);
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

export function deriveProbeForItem(
  model: Pick<Model, "byId">,
  item: TreeItem | undefined,
  limits: Limits,
  now = Date.now(),
): SimulationProbe {
  const defaults = triggerDefaults(item?.group ?? "root");
  const defaultPhase = item?.draft?.spec.phase ?? defaults.phase;
  const defaultOn = item?.draft?.spec.on ?? defaults.on;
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
  const facts: Facts = {};
  for (let i = trail.length - 1; i >= 0; i--) {
    const current = trail[i];
    const raw = current.draft
      ? at(current.draft.spec.root, current.path!)
      : current.entry;
    if (current.requires) sampleGuardFacts(current.requires, facts, limits, now);
    if (raw?.when) sampleGuardFacts(raw.when, facts, limits, now);
    if (raw?.type === "condition" && raw.path && raw.op)
      sampleGuardFacts(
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
          sampleGuardFacts(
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
      : phase === defaultPhase
        ? defaultOn
        : defaultOnForPhase[phase]);
  const text = typeof facts.event?.text === "string" ? facts.event.text : "";
  if (facts.event?.text !== undefined) delete facts.event.text;
  const contextKind =
    contextKindIds.find((kind) => kind === facts.context?.kind) ??
    "conversation";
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
