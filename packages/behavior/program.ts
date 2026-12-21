import { liveCooldowns } from "./cooldowns.ts";
import { recordCheck } from "./history.ts";
import { countSkill, shortcutAvailable } from "./skillNodes.ts";
import { blackboard } from "../autonomy/index.ts";
import { Problem, type Store } from "../storage/index.ts";
import type { Tree } from "./index.ts";
import { entries as walk, type Definition, type Entry } from "./root.ts";
import type { Facts, Node } from "./evaluator.ts";
import { BehaviorRun } from "./machine.ts";
import { providerFields, type Provider } from "../contracts/tree.ts";

// Live executions, hypothetical edits and history playback traverse the same topology.
export function evaluation(
  store: Store,
  definition: Definition,
  phase: string,
  on: string,
  chat: string,
  facts: Facts,
  cooldowns = liveCooldowns(store, definition, chat, phase, on),
  exclude?: ReadonlySet<string>,
) {
  const defaults =
    facts.chat && facts.now !== undefined
      ? undefined
      : blackboard(store, chat, facts.now ?? Date.now(), false);
  const board = {
    ...defaults,
    ...facts,
    chat: { ...defaults?.chat, ...facts.chat, id: chat },
    ...(phase === "event" ? { event: { kind: on, ...facts.event } } : {}),
    ...(phase === "context"
      ? { context: { kind: "chat", ...facts.context } }
      : {}),
    phase,
    on,
    limits: definition.limits,
  };
  const projectId = facts.event?.projectId ?? board.chat.projectId;
  const entries = new Map<string, Entry>();
  const paths = new Map<Node, string>();
  for (const node of walk(definition)) {
    paths.set(node, node.id);
    entries.set(node.id, node);
  }
  const run = new BehaviorRun(definition, board, {
    paths,
    cooldowns,
    clock: () => board.now ?? Date.now(),
    accept(node) {
      if (exclude?.has(node.id)) return false;
      if (!node.rule) return true;
      const { scope } = node.rule.spec;
      return (
        !facts.readOnly &&
        (!scope.conversationId || scope.conversationId === chat) &&
        (!scope.projectId || scope.projectId === projectId) &&
        shortcutAvailable(store, node.rule, projectId)
      );
    },
  });
  return { run, entries, revision: definition.revision };
}
export function program(
  tree: Tree,
  phase: string,
  on: string,
  chat: string,
  facts: Facts,
  track = true,
  exclude?: ReadonlySet<string>,
) {
  const definition = tree.root();
  const result = evaluation(
    tree.store,
    definition,
    phase,
    on,
    chat,
    facts,
    undefined,
    exclude,
  );
  if (track)
    result.run.options.observeLeaf = (path, node, status, started) => {
      tree.activity.observe(path, node, status, started);
      if (
        node.type === "skill" &&
        (status === "success" || status === "failure")
      ) {
        const rule = result.entries.get(path.split(".")[0])?.rule;
        if (rule) countSkill(tree.store, rule, node, status === "success");
      }
    };
  return result;
}
export function decision(
  { run, entries }: ReturnType<typeof evaluation>,
  phase: string,
) {
  const fields = new Set<string>();
  const selected = [];
  let approval: "ask" | "deny" = "deny";
  let agent: string | undefined;
  let route = "none";
  const actions: Node[] = [];
  for (const [id, { rule }] of entries) {
    const frame = run.frames.get(id);
    if (!frame || frame.skipped) continue;
    if (rule) {
      const result = run.preview(id);
      if (
        phase === "before_action" &&
        (result.trace.some((row) => row.missing) ||
          result.plan.some((n) => n.type === "stop"))
      )
        throw new Problem(`规则「${rule.title}」阻止此操作`, 403);
      if (result.status !== "success") continue;
      selected.push({ rule, result });
      actions.push(...result.plan);
      if (route === "none") route = "handled";
    } else if (frame.status === "success" && frame.action)
      actions.push(frame.action);
  }
  for (const action of actions) {
    switch (action.type) {
      case "inject":
        for (const id of (action.providers ?? []) as Provider[])
          for (const field of providerFields[id]) fields.add(field);
        break;
      case "ask":
        approval = "ask";
        break;
      case "agent":
        agent = action.agent;
        route = "agent";
        break;
      case "remind":
      case "message":
      case "skill":
        if (route === "none") route = "handled";
        break;
    }
  }
  return {
    selected,
    fields: [...fields],
    actions,
    approval,
    agent,
    route,
    trace: run.trace(),
  };
}
export function decide(
  tree: Tree,
  phase: string,
  on: string,
  chat: string,
  facts: Facts,
  track = phase !== "event" && phase !== "after_action",
) {
  const result = program(tree, phase, on, chat, facts, track);
  const { run } = result;
  run.options.clock = () => facts.now ?? Date.now();
  run.tick();
  if (track) {
    if (run.frames.get("root")?.claimed || phase === "approval")
      tree.recordTrace(result, chat);
    if (
      phase === "context" ||
      phase === "before_action" ||
      phase === "approval"
    )
      recordCheck(tree.store, chat, result);
  }
  return decision(result, phase);
}
