import { learningCapabilities } from "../contracts/policies.ts";
import { decide } from "./program.ts";
import { assignLeafIds, TreeActivity } from "./activity.ts";
import { ensure, Store, uid } from "../storage/index.ts";
import { recordRevision } from "./versions.ts";
import type { Item } from "../contracts/index.ts";
import {
  ruleSchema,
  validateTree,
  type Node,
  type Facts,
} from "./evaluator.ts";
export * from "./evaluator.ts";
export { ruleGuide } from "./guide.ts";
import { rootOf, type Entry } from "./root.ts";
import type { Memory } from "../memory/index.ts";
export class Tree {
  memory: Memory;
  store: Store;
  requireAgent: (name: string, background: boolean) => void;
  activity: TreeActivity;
  constructor(
    store: Store,
    memory: Memory,
    requireAgent: Tree["requireAgent"],
  ) {
    this.memory = memory;
    this.store = store;
    this.requireAgent = requireAgent;
    this.activity = new TreeActivity(store);
  }
  overview() {
    const root = this.root();
    const recent = this.store.all("decision", undefined, 1)[0];
    const lit: string[] =
      recent?.treeRevision === root.revision &&
      recent.trace &&
      Object.entries(recent.versions ?? {}).every(
        ([id, version]) => this.store.get(id)?.version === version,
      )
        ? recent.trace
            .filter((step: { status: string }) =>
              ["running", "success"].includes(step.status),
            )
            .map((step: { path: string }) => step.path)
        : [];
    return { ...root, lit, activity: this.activity.snapshot() };
  }
  visible(rule: Item, chat: string) {
    const { conversationId, workspaceId } = rule.spec.scope;
    if (conversationId && conversationId !== chat) return false;
    return (
      !workspaceId ||
      this.store.get(workspaceId)?.ownerChat === chat ||
      this.store.get(chat)?.projectId === workspaceId
    );
  }
  visibleRules(chat: string) {
    return this.store
      .all("rule", undefined, -1)
      .filter((rule) => this.visible(rule, chat));
  }
  forAgent(chat: string) {
    return rootOf(this.store, this.visibleRules(chat));
  }
  hasEventOverride(chat: string, trigger: string) {
    return this.forAgent(chat).children.some((branch) => {
      const entries: Entry[] =
        branch.kind === "custom" ? [branch] : branch.children;
      return entries.some(
        (entry) =>
          entry.enabled &&
          entry.phase === "event" &&
          (entry.rule?.spec.on === trigger ||
            (entry.trigger === trigger && entry.node?.agent)),
      );
    });
  }
  private cooldownId(rule: Item, chat: string) {
    return `cooldown_${rule.id}_${chat}`;
  }
  cooldowns(rule: Item, chat: string) {
    const state = this.store.get(this.cooldownId(rule, chat));
    return state?.version === rule.version ? state?.values : {};
  }
  recordCooldowns(rule: Item, chat: string, touched: Record<string, number>) {
    if (!Object.keys(touched).length) return;
    const values = { ...this.cooldowns(rule, chat), ...touched };
    this.store.put(
      "ruleCooldown",
      { chat, version: rule.version, values },
      this.cooldownId(rule, chat),
    );
  }
  private checkEdit(
    origin: string,
    byOwner: boolean,
    rule?: Item,
    revision?: number,
  ) {
    this.store.need(origin, "chat");
    const mode = this.store.prefs()["learning.mode"];
    if (!byOwner) {
      ensure(learningCapabilities(mode).author, "学习已暂停");
      if (rule) {
        const { conversationId, workspaceId } = rule.spec.scope;
        ensure(
          conversationId === origin &&
            (!workspaceId || this.store.get(workspaceId)?.ownerChat === origin),
          "助手只能修改当前聊天的规则",
          403,
        );
        ensure(
          rule.spec.phase !== "before_action",
          "只有你可以修改已有的权限规则",
          403,
        );
      }
    }
    ensure(
      !rule || rule.revision === revision,
      "规则已变更，请刷新后再试",
      409,
    );
    return mode;
  }
  deletionTarget(
    origin: string,
    id: string,
    revision: number,
    byOwner: boolean,
  ) {
    const rule = this.store.need(id, "rule");
    this.checkEdit(origin, byOwner, rule, revision);
    ensure(
      !this.store
        .byStatus("execution", "running")
        .some((run) => run.ruleId === id),
      "规则正在执行，请在执行结束后删除",
      409,
    );
    return rule;
  }
  remove(origin: string, id: string, revision: number, byOwner: boolean) {
    return this.store.tx(() => {
      const rule = this.deletionTarget(origin, id, revision, byOwner);
      for (const row of this.store.all("ruleCooldown")) {
        if (row.id === this.cooldownId(rule, row.chat)) this.store.del(row.id);
      }
      this.activity.clear(rule.id);
      this.store.del(rule.id);
      recordRevision(this.store.home, rule.id, null);
      return { id: rule.id, title: rule.title };
    });
  }
  save(
    origin: string,
    title: string,
    definition: unknown,
    id?: string,
    revision?: number,
    byOwner = true,
  ) {
    const old = id ? this.store.need(id, "rule") : undefined;
    const mode = this.checkEdit(origin, byOwner, old, revision);
    const {
      id: ignoredId,
      version: ignoredVersion,
      ...body
    } = definition as Record<string, unknown>;
    const spec = ruleSchema.parse(structuredClone(body));
    ensure(typeof title === "string" && title.trim(), "请填写名称");
    if (!byOwner) spec.scope.conversationId ??= origin;
    if (spec.scope.workspaceId) {
      const project = this.store.need(spec.scope.workspaceId, "project");
      ensure(
        byOwner || project.ownerChat === origin,
        "项目不在当前聊天范围",
        403,
      );
    }
    const agents = validateTree(spec.root as Node, spec.phase);
    for (const agent of agents)
      this.requireAgent(agent, spec.on !== "message.received");
    const bind = (node: Node) => {
      if (node.type === "inject" && node.memory) {
        this.memory.files.refresh();
        node.memory = node.memory.map((ref: string) => {
          const row = this.memory.resolve(
            spec.scope.conversationId || origin,
            ref,
          );
          ensure(row, "请选择当前范围内已确认的记忆");
          if (row.scope === "chat") spec.scope.conversationId ??= row.chat;
          if (row.scope === "project") {
            spec.scope.workspaceId ??= row.place;
            ensure(
              spec.scope.workspaceId === row.place,
              "请选择同一项目的记忆",
            );
          }
          return row.id;
        });
      }
      if (node.type === "skill") {
        const skill = this.store.need(node.skillId, "skill");
        spec.scope.conversationId ??= skill.chat;
        ensure(
          skill.chat === spec.scope.conversationId &&
            skill.program &&
            skill.version === node.version,
          "需要同一聊天中有效的程序技能版本",
        );
      }
      for (const child of node.children || []) bind(child);
    };
    bind(spec.root as Node);
    assignLeafIds(spec.root as Node, old?.spec.root);
    const chat = spec.scope.conversationId;
    if (chat) this.store.need(chat, "chat");
    ensure(
      byOwner ||
        ((!chat || chat === origin) &&
          (!old ||
            (old.spec.scope.conversationId === chat &&
              old.spec.scope.workspaceId === spec.scope.workspaceId))),
      "不能跨聊天修改规则或扩大已有规则的范围",
      403,
    );
    const ruleId = old?.id || uid("rule");
    const version = (old?.version || 0) + 1;
    const commit = recordRevision(this.store.home, ruleId, {
      title,
      version,
      ...spec,
    });
    this.store.put("ruleVersion", {
      ruleId,
      version,
      spec,
      commit,
      title,
    });
    return this.store.put(
      "rule",
      {
        title,
        spec,
        version,
        commit,
        enabled:
          old && byOwner
            ? old.enabled
            : byOwner || (mode === "on" && (old?.enabled ?? true)),
        hits: 0,
        lastHit: null,
      },
      ruleId,
    );
  }
  root() {
    return rootOf(this.store);
  }
  private editable(revision: number) {
    const root = this.root();
    ensure(root.revision === revision, "行为树已变更，请刷新", 409);
    return root.children
      .flatMap((branch) => (branch.kind === "builtin" ? branch.children : []))
      .filter((entry) => !entry.rule && !entry.locked);
  }
  setAgent(id: string, agent: string | null, revision: number) {
    const entry = this.editable(revision).find((item) => item.id === id);
    ensure(entry?.node?.type === "agent", "请选择助手节点");
    const agents = { ...this.store.get("bot_tree")?.agents };
    if (agent === null) delete agents[id];
    else {
      this.requireAgent(agent, entry.trigger !== "message.received");
      agents[id] = agent;
    }
    return this.store.put("treeSettings", { agents }, "bot_tree");
  }
  toggle(id: string, enabled: boolean, revision: number) {
    const entries = this.editable(revision);
    ensure(
      entries.some((entry) => entry.id === id) && typeof enabled === "boolean",
      "该节点不可更改",
    );
    const disabled = entries
      .filter((entry) => (entry.id === id ? !enabled : !entry.enabled))
      .map((entry) => entry.id);
    return this.store.put("treeSettings", { disabled }, "bot_tree");
  }
  decide(phase: string, on: string, chat: string, facts: Facts) {
    return decide(this, phase, on, chat, facts);
  }
  evaluate(phase: string, on: string, chat: string, facts: Facts) {
    return this.decide(phase, on, chat, facts).selected;
  }
}
