import { saveRuleCooldowns } from "./cooldowns.ts";
import { resolveSkill } from "./skillNodes.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { automatedReply, canQueueAgent } from "../core/agent.ts";
import { primaryRunContext } from "../execution/context.ts";
import { dispatchTask, triggerFor } from "../tasks/triggers.ts";
import { queueReport } from "../tasks/reports.ts";
import type { Life } from "../core/life.ts";
import { err } from "../core/problem.ts";
import { ensure, Problem, digest } from "../storage/index.ts";
import { type Node } from "./index.ts";
import type { Item } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import {
  type EventInput,
  type AgentEvent,
  eventFacts,
  dedupeKey,
  record,
  enqueue,
  repeatedEvent,
} from "../events/index.ts";
import type { BuiltinSkill } from "../contracts/tree.ts";
import type { Facts } from "./evaluator.ts";
import { program } from "./program.ts";
import { modelEntryTitle } from "./modelNames.ts";
import type { Entry } from "./root.ts";

export type Cycle = {
  controller: AbortController;
  facts: Facts;
  precomputedFacts?: ReturnType<typeof eventFacts> & Facts;
  exclude?: ReadonlySet<string>;
  actions: Partial<
    Record<BuiltinSkill, (signal: AbortSignal) => unknown | Promise<unknown>>
  >;
  finish?: (failure?: unknown) => void;
};

export type Inbound = {
  readOnly?: boolean;
  response?: string;
  signal: AbortSignal;
  runContext?: RunContext;
  agent?: string;
  model?: string;
  effort?: string;
  fallback: string;
  run: (
    agent: string,
    instructions: string | undefined,
    signal: AbortSignal,
    branch?: string,
    model?: string,
    effort?: string,
  ) => Promise<string | void>;
};

function eventRun(
  work: Life,
  conversationId: string,
  event: AgentEvent,
  runId?: string,
): RunContext {
  const message =
    event.messageId && work.s.findMessage(event.messageId)
      ? work.s.msg(event.messageId)
      : undefined;
  return primaryRunContext(work, conversationId, {
    runId: runId ?? event.messageId ?? "behavior_" + event.id,
    message,
    source: event.source,
  });
}

export async function post(
  this: Life,
  conversationId: string,
  input: EventInput,
  phase = "event",
  owner?: AbortController,
) {
  const started = Promise.withResolvers<void>();
  const finished = this.fire(
    conversationId,
    input,
    phase,
    undefined,
    started.resolve,
    owner,
  );
  await Promise.race([
    started.promise,
    finished.catch((error) => {
      console.error(err(error));
    }),
  ]);
}

export async function fire(
  this: Life,
  conversationId: string,
  input: EventInput,
  phase = "event",
  inbound?: Inbound,
  started?: () => void,
  owner?: AbortController,
  cycle?: Cycle,
) {
  const facts = cycle?.precomputedFacts
    ? { ...cycle.precomputedFacts, readOnly: inbound?.readOnly }
    : {
        ...eventFacts(this, conversationId, input),
        ...(cycle?.facts ?? {}),
        readOnly: inbound?.readOnly,
      };
  const { event } = facts;
  const plan = program(
    this.tree,
    phase,
    event.kind,
    conversationId,
    facts,
    true,
    cycle?.exclude,
  );
  const { run, entries, revision } = plan;
  const key = record(
    this,
    conversationId,
    facts,
    "none",
    [],
    phase,
    "running",
  );
  if (!key) return 0;
  const controller = cycle?.controller ?? new AbortController();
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
        conversationId,
        dedupeKey(rule.spec.dedupeBy, facts),
      ]);
    if (this.s.get(id)) return false;
    this.s.tx(() => {
      hits.set(
        rule.id,
        this.s.put(
          "execution",
          {
            conversationId,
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
      this.s.patchQuiet(rule.id, {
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
    if (route === "none") route = "handled";
    if (rule && !hit(rule)) return "skip";
    if (node.type === "agent") {
      route = "agent";
      const override = rule
        ? (node.agent ?? inbound?.agent)
        : (inbound?.agent ?? node.agent);
      const agent = override ?? inbound?.fallback;
      const model = node.agent ? node.model : inbound?.model;
      const effort = node.agent ? node.effort : inbound?.effort;
      if (!inbound) {
        const text =
          [node.text, event.title].filter(Boolean).join(" · ") ||
          rule?.title ||
          "跟进";
        if (!rule)
          return queueAgent(this, conversationId, text, event, agent, model, effort);
        return automatedReply(
          this,
          conversationId,
          text,
          event,
          agent,
          active,
          model,
          effort,
          `${rule.id}:${path}`,
        );
      }
      return this.checkAction(
        inbound.runContext ?? eventRun(this, conversationId, event),
        "agent_run",
        { source: event.source, event: event.kind, agent },
        active,
        { effect: "read" },
      ).then(() => {
        active.throwIfAborted();
        return inbound.run(
          agent,
          node.text || undefined,
          active,
          rule ? path : undefined,
          model,
          effort,
        );
      });
    }
    if (node.type === "skill" && node.builtin) {
      const perform = cycle?.actions[node.builtin as keyof Cycle["actions"]];
      ensure(perform, "当前事件没有处理这个动作的程序");
      return Promise.resolve(perform(active));
    }
    if (node.type === "nothing" || node.type === "stop") return;
    return executeAction(
      this,
      conversationId,
      entry,
      node,
      event,
      active,
      `${key}:${path}`,
    ).then((receipt) => {
      if (receipt?.id && inbound) inbound.response = receipt.id;
      return receipt?.value;
    });
  };
  let failure: unknown;
  try {
    await run.run(signal, () => {
      this.tree.activity.flush();
      this.s.patchDecision(key, {
        trace: run.trace(),
        route,
        ruleIds: [...hits.keys()],
        versions,
        treeRevision: revision,
      });
      this.tree.recordTrace(plan, conversationId);
      if (run.frames.get("root")?.status === "running") started?.();
    });
    if (
      inbound &&
      event.messageId &&
      event.kind === "message.received" &&
      route === "none"
    ) {
      inbound.response = this.s.add(
        conversationId,
        "assistant",
        "这条消息未交给模型。可在行为树的事件调度中开启「交给主助手」。",
        { replyTo: event.messageId },
      ).id;
    }
    return hits.size;
  } catch (error) {
    if (!signal.aborted) failure = error;
    if (inbound) throw error;
    return hits.size;
  } finally {
    this.active.delete(key);
    cycle?.finish?.(failure);
    const stopped = signal.aborted;
    this.s.patchDecision(key, {
      status: stopped ? "cancelled" : failure ? "needs_review" : "completed",
      trace: run.trace(),
      error: failure ? err(failure) : undefined,
      repeated:
        phase === "event"
          ? repeatedEvent(this, conversationId, event, route)
          : undefined,
    });
    for (const [id, recordRow] of hits) {
      const frame = run.frames.get(id)!;
      const result = run.preview(id);
      const problem = frame.error;
      saveRuleCooldowns(
        this.s,
        conversationId,
        entries.get(id)!.rule!,
        result.touched,
      );
      this.s.patch(recordRow.id, {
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
        enqueue(this.s, conversationId, {
          kind: "skill.failed",
          id: recordRow.id,
          source: "skill",
          cause: event.id,
          correlationId: event.correlationId,
          title: recordRow.title,
        });
      if (failure)
        this.s.inbox(
          conversationId,
          "自动化需要核对 · " + recordRow.title,
          err(problem),
          { ref: recordRow.id },
        );
    }
  }
}

async function executeAction(
  work: Life,
  conversationId: string,
  entry: Entry,
  node: Node,
  event: AgentEvent,
  signal: AbortSignal,
  key: string,
) {
  const { s } = work;
  const { rule } = entry;
  const fallbackTitle = entry.title ?? modelEntryTitle(entry);
  const text = node.text || fallbackTitle;
  const actionRun = eventRun(work, conversationId, event);
  if (node.type === "remind") {
    const title = node.subject || fallbackTitle;
    await work.checkAction(
      actionRun,
      "notify_owner",
      { title, text },
      signal,
      { read: true },
    );
    signal.throwIfAborted();
    s.once(
      key,
      { title, text },
      () =>
        s.inbox(conversationId, title, text, {
          rule: rule?.id,
          sourceLabel: event.notice?.sourceLabel,
          links: event.notice?.links,
          schedule: event.notice?.schedule,
          task: event.notice?.task,
          approval: event.notice?.approval,
          ref: event.notice?.ref,
        }).id,
    );
    return;
  }
  if (node.type === "message") {
    await work.checkAction(
      actionRun,
      "message_send",
      { text },
      signal,
      { effect: "read" },
    );
    signal.throwIfAborted();
    const id = s.once(
      key,
      { text },
      () =>
        s.add(conversationId, "system", text, {
          rule: rule?.id,
          replyTo: event.messageId,
          schedule: event.scheduleId,
          task: event.taskId,
          files: event.files,
        }).id,
    );
    return { id, value: text };
  }
  if (node.type === "skill") {
    const skill = resolveSkill(s, rule, node);
    await work.checkAction(
      actionRun,
      "skill_run",
      { skillId: skill.id },
      signal,
      { effect: "read" },
    );
    const input = node.input ?? event;
    const result = await work.skills.execute(
      conversationId,
      skill.id,
      input,
      signal,
    );
    signal.throwIfAborted();
    ensure(
      (!rule ||
        (s.need(rule.id).enabled &&
          s.need(rule.id).version === rule.version)) &&
        s.need(skill.id).enabled &&
        learningCapabilities(s.prefs()["learning.mode"]).execute,
      "规则或技能已停用",
    );
    if (result.status !== "ok") {
      const reason = String(result.reason || "缺少数据");
      const name = rule?.title || entry.title || skill.title;
      const message = `「${name}」需要核对。${reason}`;
      if (result.status === "escalate" && event.kind !== "skill.escalated")
        enqueue(s, conversationId, {
          kind: "skill.escalated",
          skillId: skill.id,
          trigger: event.kind,
          source: "skill",
          id: digest([rule?.id ?? entry.id, skill.id, event.id]),
          cause: event.id,
          correlationId: event.correlationId,
          title: message,
        });
      throw new Problem(message);
    }
    return { value: result.data ?? result };
  }
}

function queueAgent(
  work: Life,
  conversationId: string,
  text: string,
  event: AgentEvent,
  agent?: string,
  model?: string,
  effort?: string,
) {
  const s = work.s;
  const id = "agent_" + digest([event.kind, event.id, conversationId]);
  if (!canQueueAgent(work, conversationId, agent)) {
    s.once(id, { conversationId, text }, () =>
      s.inbox(conversationId, "需要处理", text),
    );
    return;
  }
  if (event.taskReport) {
    const label = text === event.title ? "任务进展 · " + text : text;
    queueReport(s, conversationId, event.taskReport, id, label, agent, model, effort);
  } else {
    dispatchTask(work, conversationId, {
      ...triggerFor(s, event),
      goal: [text, event.note].filter(Boolean).join("\n"),
      title: event.title, agent, model, effort, correlationId: event.correlationId,
    });
  }
  work.scheduleDrain();
}
