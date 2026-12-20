import { executionChat } from "../context/projectScope.ts";
import { countSkill } from "./skillNodes.ts";
import { blackboard } from "../autonomy/index.ts";
import { Problem } from "../storage/index.ts";
import type { Tree } from "./index.ts";
import type { Entry } from "./root.ts";
import type { Facts, Node } from "./evaluator.ts";
import { BehaviorRun } from "./machine.ts";

export function program(
  tree: Tree,
  phase: string,
  on: string,
  chat: string,
  facts: Facts,
  track = true,
) {
  const conversation = executionChat(tree.store, chat);
  const projectId = facts.event?.projectId ?? conversation.projectId;
  const clarify = on === "message.received" && !!facts.event?.ambiguous?.length;
  const paths = new Map<Node, string>();
  const entries = new Map<string, Entry>();
  const cooldowns: Record<string, number> = {};
  const direct: string[] = [];
  const named = (id: string, node: Node) => {
    paths.set(node, id);
    return node;
  };
  function eligible(entry: Entry) {
    if (!entry.enabled || entry.phase !== phase) return false;
    const spec = entry.rule?.spec;
    if (spec)
      return (
        !facts.readOnly &&
        spec.on === on &&
        (!spec.scope.conversationId || spec.scope.conversationId === chat) &&
        (!spec.scope.projectId || spec.scope.projectId === projectId)
      );
    if (phase === "approval") return entry.id === on;
    if (entry.id === "clarify") return clarify;
    if (entry.id === "default_notice") return !!facts.event?.notice;
    if (entry.id === "task_report") return !!facts.event?.taskReport;
    return !entry.trigger || entry.trigger === on;
  }
  function compile(entry: Entry) {
    const { id, rule } = entry;
    entries.set(id, entry);
    if (rule) {
      for (const [path, until] of Object.entries<number>(
        tree.cooldowns(rule, chat),
      ))
        cooldowns[id + path.slice(4)] = until;
      return named(id, rule.spec.root);
    }
    return named(id, entry.node ?? { type: id });
  }
  const definition = tree.root();
  const children: Node[] = [];
  for (const branch of definition.children) {
    if (branch.kind === "custom") {
      if (eligible(branch) && !clarify) {
        direct.push(branch.id);
        children.push(compile(branch));
      }
    } else {
      const nodes = branch.children.filter(eligible).map(compile);
      if (nodes.length)
        children.push(
          named(branch.id, {
            type: branch.type,
            policy: branch.policy,
            children: nodes,
          }),
        );
    }
  }
  const run = new BehaviorRun(
    { type: definition.type, policy: definition.policy, children },
    {
      ...(phase === "before_action"
        ? blackboard(tree.store, chat, Date.now(), true)
        : {}),
      ...facts,
      chat: { id: chat, projectId: conversation.projectId },
    },
    { paths, cooldowns },
  );
  if (track)
    run.options.observeLeaf = (path, node, status, started) => {
      tree.activity.observe(path, node, status, started);
      if (
        node.type !== "skill" ||
        (status !== "success" && status !== "failure")
      )
        return;
      const rule = entries.get(path.split(".")[0])?.rule;
      if (rule) countSkill(tree.store, rule, node, status === "success");
    };
  run.options.guard = (path) =>
    path !== "dispatch" ||
    !direct.some((id) => {
      const result = run.frames.get(id);
      return result && (result.status !== "failure" || result.error);
    });
  return { run, entries, revision: definition.revision };
}

export function decide(
  tree: Tree,
  phase: string,
  on: string,
  chat: string,
  facts: Facts,
) {
  const { run, entries } = program(
    tree,
    phase,
    on,
    chat,
    facts,
    phase !== "event" && phase !== "after_action",
  );
  run.options.clock = () => facts.now ?? Date.now();
  run.tick();
  const fields: string[] = [];
  let approval: "ask" | "deny" = "deny";
  let expire = false;
  let agent: string | undefined;
  let route = "none";
  const selected = [];
  for (const [id, entry] of entries) {
    if (!run.frames.has(id)) continue;
    const { rule } = entry;
    if (rule) {
      const result = run.preview(id);
      if (
        phase === "before_action" &&
        (result.trace.some((row) => row.missing) ||
          result.plan.some((step) => step.type === "stop"))
      )
        throw new Problem(`规则「${rule.title}」阻止此操作`, 403);
      if (result.status !== "success") continue;
      selected.push({ rule, result });
      const call = result.plan.find((step) => step.type === "agent");
      if (call) {
        agent = call.agent;
        route = "agent";
      } else if (route === "none") route = "handled";
    } else {
      if (entry.fields) fields.push(...entry.fields);
      if (phase === "approval") approval = "ask";
      if (id === "expire") expire = true;
      if (id === "clarify") route = "clarify";
      if (id === "default_notice") route = "notify";
      if (entry.node) {
        route = "agent";
        agent = entry.node.agent;
      }
    }
  }
  return {
    selected,
    fields,
    approval,
    expire,
    agent,
    route,
    trace: run.trace(),
  };
}
