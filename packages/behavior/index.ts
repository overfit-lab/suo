import { executionChat } from "../context/projectScope.ts";
import { saveTreeCooldowns, ruleCooldownId } from "./cooldowns.ts";
import { auditSkills, validateSkills } from "./skillNodes.ts";
import { thresholds } from "../contracts/learning.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { decide, type evaluation } from "./program.ts";
import { assignLeafIds, TreeActivity } from "./activity.ts";
import { ensure, Store, uid } from "../storage/index.ts";
import { recordRevision, recordRule } from "./versions.ts";
import type { Item } from "../contracts/index.ts";
import {
  ruleSchema,
  validateTree,
  type Node,
  type Facts,
} from "./evaluator.ts";
export * from "./evaluator.ts";
export { ruleGuide } from "./guide.ts";
import { rootOf, initializeTree, treeForAgent } from "./root.ts";
import { changeTree, configurable, editTree } from "./topology.ts";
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
    initializeTree(store);
    auditSkills(store);
  }
  overview() {
    const root = this.root();
    const recent = this.store.get("last_tree_trace");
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
    const { conversationId, projectId } = rule.spec.scope;
    if (conversationId && conversationId !== chat) return false;
    return !projectId || executionChat(this.store,chat).projectId === projectId;
  }
  visibleRules(chat: string) {
    return this.store
      .all("rule", undefined, -1)
      .filter((rule) => this.visible(rule, chat));
  }
  forAgent(chat: string) {
    return treeForAgent(rootOf(this.store, this.visibleRules(chat)));
  }
  hasEventOverride(chat: string, trigger: string) {
    const choice = decide(
      this,
      "event",
      trigger,
      chat,
      { event: { kind: trigger } },
      false,
    );
    return !!choice.agent || choice.selected.length > 0;
  }
  recordTrace(
    { run, entries, revision }: ReturnType<typeof evaluation>,
    chat: string,
  ) {
    const versions: Record<string, number> = {};
    const trace = run.trace();
    for (const { path } of trace) {
      const rule = entries.get(path)?.rule;
      if (rule) versions[path] = rule.version;
    }
    const values = Object.fromEntries(
      Object.entries(run.touched).filter(
        ([id]) => entries.has(id) && !entries.get(id)?.rule,
      ),
    );
    saveTreeCooldowns(this.store, chat, revision, values);
    this.store.put(
      "treeTrace",
      { trace, treeRevision: revision, versions, chat, phase: run.facts.phase },
      "last_tree_trace",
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
        ensure(
          rule.spec.scope.conversationId === origin &&
            this.visible(rule, origin),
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
        if (row.id === ruleCooldownId(rule, row.chat)) this.store.del(row.id);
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
    if (spec.scope.projectId) {
      const project = this.store.need(spec.scope.projectId, "project");
      ensure(
        byOwner || executionChat(this.store,origin).projectId === project.id,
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
            spec.scope.projectId ??= row.project;
            ensure(
              spec.scope.projectId === row.project,
              "请选择同一项目的记忆",
            );
          }
          return row.id;
        });
      }
      for (const child of node.children || []) bind(child);
    };
    validateSkills(this.store, spec.root as Node);
    bind(spec.root as Node);
    assignLeafIds(spec.root as Node, old?.spec.root);
    const chat = spec.scope.conversationId;
    if (chat) this.store.need(chat, "chat");
    ensure(
      byOwner ||
        ((!chat || chat === origin) &&
          (!old ||
            (old.spec.scope.conversationId === chat &&
              old.spec.scope.projectId === spec.scope.projectId))),
      "不能跨聊天修改规则或扩大已有规则的范围",
      403,
    );
    const ruleId = old?.id || uid("rule");
    const version = (old?.version || 0) + 1;
    const enabled =
      old && byOwner
        ? old.enabled
        : byOwner || (mode === "on" && (old?.enabled ?? true));
    const commit = recordRule(this.store, ruleId, {
      title,
      version,
      enabled,
      spec,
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
        enabled,
        origin: byOwner ? "owner" : (old?.origin ?? "agent"),
        skillOutcomes: {},
        disabledReason: null,
        hits: 0,
        lastHit: null,
      },
      ruleId,
    );
  }
  learn(
    chat: string,
    title: string,
    definition: unknown,
    key: string,
    source: string,
  ) {
    // Retain the admission key when a rule is removed or edited by its owner.
    const id = "admitted_" + key;
    if (
      this.store.get(id) ||
      this.visibleRules(chat).some((row) => row.title === title)
    )
      return;
    return this.store.tx(() => {
      const rule = this.save(
        chat,
        title,
        definition,
        undefined,
        undefined,
        false,
      );
      this.store.put("admission", { chat, rule: rule.id }, id);
      return this.store.patch(rule.id, { source });
    });
  }
  root() {
    return rootOf(this.store);
  }
  setAgent(id: string, agent: string | null, revision: number) {
    return changeTree(this.store, revision, (root) => {
      const node = configurable(root, id);
      ensure(
        node.type === "agent" ||
          (node.type === "skill" &&
            !!node.builtin &&
            ["quiet_review", "dreaming"].includes(node.builtin)),
        "请选择助手节点",
      );
      if (agent === null) delete node.agent;
      else {
        this.requireAgent(agent, node.on !== "message.received");
        node.agent = agent;
      }
      return id;
    });
  }
  setLimits(values: unknown, revision: number) {
    return changeTree(this.store, revision, (_, state) => {
      state.limits = thresholds.parse(values);
      return "learning_evolution";
    });
  }
  toggle(id: string, enabled: boolean, revision: number) {
    ensure(typeof enabled === "boolean", "请选择启用状态");
    return changeTree(this.store, revision, (root) => {
      configurable(root, id).enabled = enabled;
      return id;
    });
  }
  edit(id: string, input: unknown, revision: number, origin = "main") {
    return changeTree(this.store, revision, (root, settings) =>
      editTree(
        root,
        id,
        input,
        {
          store: this.store,
          requireAgent: this.requireAgent,
          activity: this.activity,
          resolveMemory: (ref) => {
            this.memory.files.refresh();
            const row = this.memory.resolve(origin, ref);
            ensure(row, "请选择当前范围内已确认的记忆");
            return row.id;
          },
        },
        settings,
      ),
    );
  }
  decide(phase: string, on: string, chat: string, facts: Facts) {
    return decide(this, phase, on, chat, facts);
  }
  evaluate(phase: string, on: string, chat: string, facts: Facts) {
    return this.decide(phase, on, chat, facts).selected;
  }
}
