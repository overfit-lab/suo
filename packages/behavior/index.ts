import { learningCapabilities } from "../contracts/policies.ts";
import { blackboard } from "../autonomy/index.ts";
import { ensure, Problem, Store, uid } from "../storage/index.ts";
import { recordRevision } from "./versions.ts";
import type { Item } from "../contracts/index.ts";
import {
  ruleSchema,
  validateTree,
  tick,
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
  constructor(store: Store, memory: Memory) {
    this.memory = memory;
    this.store = store;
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
  private cooldownId(rule: Item, chat: string) {
    return `cooldown_${rule.id}_${chat}`;
  }
  private cooldowns(rule: Item, chat: string) {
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
    validateTree(spec.root as Node, spec.phase);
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
  toggle(id: string, enabled: boolean, revision: number) {
    const root = this.root();
    ensure(root.revision === revision, "行为树已变更，请刷新", 409);
    const entries = root.children
      .flatMap((branch) => (branch.kind === "builtin" ? branch.children : []))
      .filter((entry) => !entry.rule && !entry.locked);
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
    const conversation = this.store.need(chat, "chat");
    if (phase === "before_action")
      facts = { ...blackboard(this.store, chat, Date.now(), true), ...facts };
    const workspace = facts.event?.workspaceId ?? conversation.projectId;
    const selected: { rule: Item; result: ReturnType<typeof tick> }[] = [];
    const fields: string[] = [];
    let route: "notify" | "model" | "handled" | "none" | "clarify" = "none";
    const clarify =
      phase === "event" &&
      on === "message.received" &&
      facts.event?.ambiguous?.length;
    let approval: "ask" | "deny" = "deny";
    let expire = false;
    for (const branch of this.root().children) {
      const direct = branch.kind === "custom";
      if (direct && clarify) continue;
      // Explicit root branches handle an event before the fallback selector.
      if (!direct && branch.type === "selector" && route !== "none") continue;
      const entries: Entry[] = direct ? [branch] : branch.children;
      for (const entry of entries) {
        if (!entry.enabled || entry.phase !== phase) continue;
        const rule = entry.rule;
        if (!rule) {
          if (entry.fields) fields.push(...entry.fields);
          if (phase === "approval" && entry.id === on) approval = "ask";
          if (entry.id === "expire") expire = true;
          if (entry.id === "default_notice" && facts.event?.notice)
            route = "notify";
          if (entry.trigger === on) route = "model";
          if (entry.id === "clarify" && clarify) {
            route = "clarify";
            break;
          }
          continue;
        }
        if (
          facts.readOnly ||
          rule.spec.on !== on ||
          (rule.spec.scope.conversationId &&
            rule.spec.scope.conversationId !== chat) ||
          (rule.spec.scope.workspaceId &&
            rule.spec.scope.workspaceId !== workspace)
        )
          continue;
        const result = tick(
          rule.spec.root,
          { ...facts, chat: { id: chat, projectId: conversation.projectId } },
          this.cooldowns(rule, chat),
          facts.now,
        );
        if (
          phase === "before_action" &&
          (result.status === "unknown" ||
            result.plan.some((step) => step.type === "stop"))
        )
          throw new Problem(`规则「${rule.title}」阻止此操作`, 403);
        if (result.status !== "success") continue;
        selected.push({ rule, result });
        if (phase === "event" && (direct || branch.type === "selector")) {
          if (result.plan.some((step) => step.type === "wake")) route = "model";
          else if (route === "none") route = "handled";
          if (!direct) break;
        }
      }
    }
    return { selected, route, fields, approval, expire };
  }
  evaluate(phase: string, on: string, chat: string, facts: Facts) {
    return this.decide(phase, on, chat, facts).selected;
  }
}
