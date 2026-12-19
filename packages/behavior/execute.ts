import { learningCapabilities } from "../contracts/policies.ts";
import { automatedReply, canQueueAgent } from "../core/agent.ts";
import { queueReport } from "../tasks/reports.ts";
import type { Life } from "../core/life.ts";
import { err } from "../core/problem.ts";
import { ensure, Problem, digest } from "../storage/index.ts";
import { type Node } from "../behavior/index.ts";
import type { Item } from "../contracts/index.ts";
import {
  type EventInput,
  type AgentEvent,
  eventFacts,
  dedupeKey,
  record,
  enqueue,
  repeatedEvent,
} from "../events/index.ts";
import { program } from "./program.ts";
export type Inbound = {
  readOnly?: boolean;
  response?: string;
  signal: AbortSignal;
  agent?: string;
  fallback: string;
  run: (
    agent: string,
    instructions: string | undefined,
    signal: AbortSignal,
    branch?: string,
  ) => Promise<string | void>;
};

export async function post(
  this: Life,
  chat: string,
  input: EventInput,
  phase = "event",
  owner?: AbortController,
) {
  const started = Promise.withResolvers<void>();
  const finished = this.fire(
    chat,
    input,
    phase,
    undefined,
    started.resolve,
    owner,
  );
  await Promise.race([started.promise, finished]);
}

export async function fire(
  this: Life,
  chat: string,
  input: EventInput,
  phase = "event",
  inbound?: Inbound,
  started?: () => void,
  owner?: AbortController,
) {
  const facts = {
    ...eventFacts(this, chat, input),
    readOnly: inbound?.readOnly,
  };
  const { event } = facts;
  const { run, entries, revision } = program(
    this.tree,
    phase,
    event.kind,
    chat,
    facts,
  );
  const key = record(this, chat, facts, "none", [], phase, "running");
  if (!key) return 0;
  const controller = new AbortController();
  const signal = inbound
    ? AbortSignal.any([controller.signal, inbound.signal])
    : controller.signal;
  this.active.set(key, controller);
  const hits = new Map<string, Item>();
  const versions = Object.fromEntries(
    [...entries].map(([id, entry]) => [id, entry.rule?.version]),
  );
  let route = "none";
  const hit = (rule: Item) => {
    const current = this.s.need(rule.id, "rule");
    ensure(
      current.enabled && current.version === rule.version,
      "规则已更新或停用",
    );
    if (hits.has(rule.id)) return true;
    const id =
      "hit_" +
      digest([
        rule.id,
        rule.version,
        chat,
        dedupeKey(rule.spec.dedupeBy, facts),
      ]);
    if (this.s.get(id)) return false;
    this.s.tx(() => {
      hits.set(
        rule.id,
        this.s.put(
          "execution",
          {
            chat,
            title: rule.title,
            ruleId: rule.id,
            eventId: event.id,
            correlationId: event.correlationId,
            version: rule.version,
            status: "running",
            event: event.kind,
          },
          id,
        ),
      );
      this.s.patch(rule.id, {
        hits: (current.hits || 0) + 1,
        lastHit: Date.now(),
      });
    });
    return true;
  };
  run.options.stop = () => {
    controller.abort();
    owner?.abort();
  };
  run.options.start = (node, path, leafSignal) => {
    const active = AbortSignal.any([signal, leafSignal]);
    this.behaviors.set(active, { key, wake: run.wake });
    active.throwIfAborted();
    const entry = entries.get(path.split(".")[0])!;
    const rule = entry.rule;
    if (rule) {
      if (route === "none" && rule.spec.parent !== "self_maintenance")
        route = "handled";
      if (!hit(rule)) return "skip";
      if (node.type === "stop") return;
      if (node.type !== "agent")
        return this.step(chat, rule, node, event, active).then((receipt) => {
          if (receipt && inbound) inbound.response = receipt.id;
          return receipt?.value;
        });
    }
    if (node.type === "agent") {
      route = "agent";
      const override = rule
        ? (node.agent ?? inbound?.agent)
        : (inbound?.agent ?? node.agent);
      const agent = override ?? inbound?.fallback;
      if (!inbound) {
        const text =
          [node.text, event.title].filter(Boolean).join(" · ") ||
          rule?.title ||
          "跟进";
        if (!rule) return queueAgent(this, chat, text, event, agent);
        return automatedReply(this, chat, text, event, agent, active);
      }
      return this.checkAction(
        chat,
        "agent_run",
        { source: event.source, event: event.kind, agent },
        active,
      ).then(() => {
        active.throwIfAborted();
        return inbound.run(
          agent,
          node.text || undefined,
          active,
          rule ? path : undefined,
        );
      });
    }
    if (entry.id === "default_notice" && event.notice) {
      route = "notify";
      const notice = event.notice;
      this.s.once("notice:" + digest([chat, event.id]), notice, () => {
        const item = this.s.inbox(chat, notice.title, notice.body, {
          schedule: notice.schedule,
        });
        if (notice.message)
          this.s.add(chat, "system", notice.message, {
            schedule: notice.schedule,
          });
        return item.id;
      });
    }
    if (entry.id === "clarify") route = "clarify";
  };
  let failure: unknown;
  try {
    await run.run(signal, () => {
      this.s.patch(key, {
        trace: run.trace(),
        route,
        ruleIds: [...hits.keys()],
        versions,
        treeRevision: revision,
      });
      if (run.frames.get("root")?.status === "running") started?.();
    });
    if (
      inbound &&
      event.messageId &&
      event.kind === "message.received" &&
      ["none", "clarify"].includes(route)
    ) {
      const text =
        route === "clarify"
          ? `你指的是${event.ambiguous!.map((title) => `「${title}」`).join("还是")}？请在聊天详情里选择话题，或在消息中写出名称。`
          : "这条消息未交给模型。可在行为树的消息分发中开启「交给主助手」。";
      inbound.response = this.s.add(chat, "assistant", text, {
        replyTo: event.messageId,
      }).id;
    }
    return hits.size;
  } catch (error) {
    if (!signal.aborted) failure = error;
    if (inbound) throw error;
    return hits.size;
  } finally {
    this.active.delete(key);
    const stopped = signal.aborted;
    this.s.patch(key, {
      status: stopped ? "cancelled" : failure ? "needs_review" : "completed",
      trace: run.trace(),
      error: failure ? err(failure) : undefined,
      repeated:
        phase === "event" ? repeatedEvent(this, chat, event, route) : undefined,
    });
    for (const [id, record] of hits) {
      const frame = run.frames.get(id)!;
      const result = run.preview(id);
      const problem = frame.error;
      this.tree.recordCooldowns(entries.get(id)!.rule!, chat, result.touched);
      this.s.patch(record.id, {
        status:
          frame.status === "cancelled"
            ? "cancelled"
            : problem
              ? "needs_review"
              : "completed",
        trace: result.trace,
        error: problem ? err(problem) : undefined,
      });
      if (!problem) continue;
      if (
        result.trace.some(
          (row) => row.type === "skill" && row.status === "failure",
        ) &&
        !event.kind.startsWith("skill.")
      )
        enqueue(this.s, chat, {
          kind: "skill.failed",
          id: record.id,
          source: "skill",
          cause: event.id,
          correlationId: event.correlationId,
          title: record.title,
        });
      if (failure)
        this.s.inbox(chat, "自动化需要核对 · " + record.title, err(problem), {
          ref: record.id,
        });
    }
  }
}
export async function step(
  this: Life,
  chat: string,
  rule: Item,
  node: Node,
  event: AgentEvent,
  signal: AbortSignal,
) {
  const s = this.s;
  const text = node.text || rule.title;
  if (node.type === "nothing") return;
  if (node.type === "remind") {
    await this.checkAction(chat, "notify_owner", { text }, signal);
    signal.throwIfAborted();
    s.inbox(chat, rule.title, text, { rule: rule.id });
    const message = s.add(chat, "system", text, {
      rule: rule.id,
      replyTo: event.messageId,
    });
    return { id: message.id, value: text };
  }
  if (node.type === "skill") {
    const skill = s.need(node.skillId, "skill");
    ensure(
      skill.chat === chat && skill.version === node.version,
      "技能版本或归属改变",
    );
    await this.checkAction(chat, "skill_run", { skillId: skill.id }, signal);
    const input = node.input ?? event;
    const result = await this.skills.execute(skill.id, input, signal);
    signal.throwIfAborted();
    ensure(
      s.need(rule.id).enabled &&
        s.need(rule.id).version === rule.version &&
        s.need(skill.id).enabled &&
        learningCapabilities(s.prefs()["learning.mode"]).execute,
      "规则或技能已停用",
    );
    if (result.status !== "ok") {
      const reason = String(result.reason || "缺少数据");
      const msg = `「${rule.title}」需要核对。${reason}`;
      if (result.status === "escalate" && event.kind !== "skill.escalated")
        enqueue(s, chat, {
          kind: "skill.escalated",
          skillId: skill.id,
          trigger: event.kind,
          source: "skill",
          id: digest([rule.id, skill.id, event.id]),
          cause: event.id,
          correlationId: event.correlationId,
          title: msg,
        });
      throw new Problem(msg);
    }
    const message = s.add(
      chat,
      "system",
      JSON.stringify(result.data ?? result).slice(0, 6000),
      { rule: rule.id, replyTo: event.messageId },
    );
    return { id: message.id, value: result.data ?? result };
  }
}

function queueAgent(
  work: Life,
  chat: string,
  text: string,
  event: AgentEvent,
  agent?: string,
) {
  const s = work.s;
  const id = "agent_" + digest([event.kind, event.id, chat]);
  if (!canQueueAgent(work, chat, agent)) {
    s.once(id, { chat, text }, () => s.inbox(chat, "需要处理", text));
    return;
  }
  if (event.taskReport) {
    queueReport(
      s,
      chat,
      event.taskReport,
      id,
      text === event.title ? "任务进展 · " + text : text,
      agent,
    );
    return;
  }
  work.chats.send(
    chat,
    {
      text:
        event.title && event.title !== text ? `${text} · ${event.title}` : text,
      clientMessageId: id,
    },
    "automation",
    { cause: event.id, correlationId: event.correlationId, agent },
  );
}
