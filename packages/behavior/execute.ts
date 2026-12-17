import type { Life } from "../core/life.ts";
import { err } from "../core/problem.ts";
import { stringify } from "csv-stringify/sync";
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
} from "../events/index.ts";
export type Inbound = {
  readOnly?: boolean;
  response?: string;
  signal: AbortSignal;
  run: (instructions?: string) => Promise<void>;
};
export async function fire(
  this: Life,
  chat: string,
  input: EventInput,
  phase = "event",
  inbound?: Inbound,
) {
  const facts = {
    ...eventFacts(this, chat, input),
    readOnly: inbound?.readOnly,
  };
  const { event } = facts;
  const decision = this.tree.decide(phase, event.kind, chat, facts);
  const key = record(
    this,
    chat,
    facts,
    decision.route,
    decision.selected.map(({ rule }) => rule.id),
    phase,
    "running",
  );
  if (!key) return 0;
  try {
    const count = await execute.call(this, chat, facts, decision, inbound);
    this.s.patch(key, { status: "completed" });
    return count;
  } catch (error) {
    this.s.patch(key, { status: "needs_review" });
    throw error;
  }
}
async function execute(
  this: Life,
  chat: string,
  facts: ReturnType<typeof eventFacts>,
  { selected, route }: ReturnType<Life["tree"]["decide"]>,
  inbound?: Inbound,
) {
  const { event } = facts;
  const run = async (instructions?: string) => {
    if (!inbound)
      return wake(this, chat, instructions || event.title || "跟进", event);
    inbound.signal.throwIfAborted();
    await this.checkAction(
      chat,
      "agent_run",
      { source: event.source, event: event.kind },
      inbound.signal,
    );
    inbound.signal.throwIfAborted();
    await inbound.run(instructions);
    inbound.signal.throwIfAborted();
  };
  if (
    route === "model" &&
    !selected.some((item) => item.result.plan.some((n) => n.type === "wake"))
  )
    await run();
  if (route === "notify" && event.notice) {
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
  if (inbound && event.messageId) {
    if (
      event.kind === "message.received" &&
      (route === "clarify" || route === "none")
    ) {
      const text =
        route === "clarify"
          ? `你指的是${event.ambiguous!.map((title: string) => `「${title}」`).join("还是")}？请在聊天详情里选择话题，或在消息中写出名称。`
          : "这条消息未交给模型。可在行为树的消息分发中开启「交给主助手」。";
      inbound.response = this.s.add(chat, "assistant", text, {
        replyTo: event.messageId,
      }).id;
    }
  }
  // Each branch reaches its own wake node before the shared assistant turn.
  // Actions following that node resume only when the turn has succeeded.
  const branches = new Set(
    selected.map((match) => runBranch(this, chat, facts, match, inbound)),
  );
  try {
    while (branches.size) {
      const calls: { text: string; check: () => void }[] = [];
      for (const branch of branches) {
        const next = await branch.next();
        if (next.done) branches.delete(branch);
        else calls.push(next.value);
      }
      if (calls.length) {
        for (const call of calls) call.check();
        await run(
          calls
            .map((call) => call.text)
            .filter(Boolean)
            .join("\n"),
        );
      }
    }
  } catch (error) {
    await Promise.allSettled(
      [...branches].map((branch) => branch.throw(error)),
    );
    throw error;
  }
  return selected.length;
}
async function* runBranch(
  work: Life,
  chat: string,
  facts: ReturnType<typeof eventFacts>,
  { rule, result }: ReturnType<Life["tree"]["decide"]>["selected"][number],
  inbound?: Inbound,
) {
  const { event } = facts;
  const key =
    "hit_" +
    digest([rule.id, rule.version, chat, dedupeKey(rule.spec.dedupeBy, facts)]);
  if (work.s.get(key)) return;
  inbound?.signal.throwIfAborted();
  const ctrl = new AbortController();
  const check = () => {
    ctrl.signal.throwIfAborted();
    const current = work.s.need(rule.id, "rule");
    ensure(
      current.enabled && current.version === rule.version,
      "规则已更新或停用",
    );
    return current;
  };
  const hit = work.s.tx(() => {
    const record = work.s.put(
      "execution",
      {
        chat,
        title: rule.title,
        ruleId: rule.id,
        eventId: event.id,
        correlationId: event.correlationId,
        version: rule.version,
        status: "running",
        trace: result.trace,
        event: event.kind,
      },
      key,
    );
    const current = check();
    work.s.patch(rule.id, {
      hits: (current.hits || 0) + 1,
      lastHit: Date.now(),
    });
    work.tree.recordCooldowns(rule, chat, result.touched);
    return record;
  });
  work.active.set(hit.id, ctrl);
  const stop = () => ctrl.abort();
  inbound?.signal.addEventListener("abort", stop, { once: true });
  try {
    for (const step of result.plan) {
      check();
      if (step.type === "wake") {
        yield { text: step.text || (inbound ? "" : rule.title), check };
        continue;
      }
      const receipt = await work.step(chat, rule, step, event, ctrl.signal);
      if (receipt && inbound) inbound.response = receipt.id;
    }
    work.s.patch(hit.id, { status: "completed" });
  } catch (e) {
    if (
      result.plan.some((n) => n.type === "skill") &&
      !event.kind.startsWith("skill.")
    )
      enqueue(work.s, chat, {
        kind: "skill.failed",
        id: hit.id,
        source: "skill",
        cause: event.id,
        correlationId: event.correlationId,
        title: rule.title,
      });
    work.s.patch(hit.id, { status: "needs_review", error: err(e) });
    work.s.inbox(chat, "自动化需要核对 · " + rule.title, err(e), {
      ref: hit.id,
    });
    if (inbound) throw e;
  } finally {
    inbound?.signal.removeEventListener("abort", stop);
    work.active.delete(hit.id);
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
    return s.add(chat, "system", text, {
      rule: rule.id,
      replyTo: event.messageId,
    });
  }
  if (node.type === "stop") {
    this.active.get(chat)?.abort();
    return;
  }
  if (node.type === "skill") {
    const skill = s.need(node.skillId, "skill");
    ensure(
      skill.chat === chat && skill.version === node.version,
      "技能版本或归属改变",
    );
    await this.checkAction(chat, "skill_run", { skillId: skill.id }, signal);
    const rows = event.rows;
    const batch = node.each === "event.rows";
    if (batch)
      ensure(
        rows && rows.length > 0 && rows.length <= 2000,
        "CSV 行数应在 1 到 2000 之间",
      );
    const values = batch ? rows!.map((row) => ({ row })) : node.input || event;
    let result: any;
    for (let i = 0; i <= Math.min(node.retries || 0, 3); i++) {
      try {
        result = await this.skills.execute(skill.id, values, signal, batch);
        break;
      } catch (e) {
        if (signal.aborted || i >= (node.retries || 0)) throw e;
      }
    }
    signal.throwIfAborted();
    ensure(
      s.need(rule.id).enabled &&
        s.need(rule.id).version === rule.version &&
        s.need(skill.id).enabled &&
        s.prefs()["learning.mode"] !== "off",
      "规则或技能已停用",
    );
    const results = batch ? result : [result];
    const exceptions = results.filter((r: any) => r.status !== "ok");
    if (exceptions.length) {
      const reason = String(exceptions[0].reason || "缺少数据");
      const msg = `${event.fileName || rule.title} 有 ${exceptions.length} 项待核对。${reason}`;
      if (
        exceptions[0].status === "escalate" &&
        event.kind !== "skill.escalated"
      )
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
    if (batch) {
      const mapped = results.map((result: any, index: number) => {
        ensure(
          result.data &&
            typeof result.data === "object" &&
            !Array.isArray(result.data) &&
            Object.keys(result.data).length,
          "没有可交付的行数据",
        );
        return {
          ...rows![index],
          ...result.data,
          _source: event.fileName,
          _row: index + 2,
          _version: event.fileVersion,
          _skill: skill.id,
        };
      });
      const output = stringify(mapped, {
        columns: [
          ...new Set<string>(mapped.flatMap((row: any) => Object.keys(row))),
        ],
        header: true,
        escape_formulas: true,
        bom: true,
      });
      const file = this.chats.file(
        chat,
        `处理结果-${event.fileName || "汇总.csv"}`,
        Buffer.from(output),
        true,
      );
      s.add(chat, "system", `已处理 ${results.length} 行 · ${rule.title}`, {
        files: [file.id],
        rule: rule.id,
        skill: skill.id,
      });
      const place = event.workspaceId && s.get(event.workspaceId)?.place;
      if (place)
        s.add(place, "system", `已生成 ${file.title}`, {
          files: [file.id],
          rule: rule.id,
        });
      s.inbox(chat, "表格已生成", file.title, { file: file.id });
      return;
    }
    return s.add(
      chat,
      "system",
      JSON.stringify(result.data ?? result).slice(0, 6000),
      { rule: rule.id, replyTo: event.messageId },
    );
  }
}

async function wake(work: Life, chat: string, text: string, event: AgentEvent) {
  const s = work.s,
    c = s.need(chat, "chat");
  const backend = c.backend || s.prefs()["agent.default"];
  const id = "wake_" + digest([event.kind, event.id, chat]);
  if (c.archived || !backend.startsWith("pi/")) {
    s.once(id, { chat, text }, () => s.inbox(chat, "需要处理", text));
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
    { cause: event.id, correlationId: event.correlationId },
  );
}
