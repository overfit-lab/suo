import { background } from "../tasks/background.ts";
import { agentReply, replyScope } from "../behavior/agent.ts";
import { eventFacts, record } from "../events/index.ts";
import { type Inbound } from "../behavior/execute.ts";
import { postMessage } from "../contracts/index.ts";
import { Life, err } from "./life.ts";
import { sanitize } from "../context/index.ts";
import type { Message, Snapshot } from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";
const concurrency = { foreground: 6, background: 2 };

export class Suo extends Life {
  start() {
    this.recover();
    this.timer = setInterval(() => {
      this.drain();
      void this.poll().catch((e) => console.error(err(e)));
    }, 1000);
    this.timer.unref();
    this.drain();
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const ctrl of this.active.values()) ctrl.abort();
    for (const id of this.mcp.pool.keys()) await this.mcp.close(id);
    while (this.active.size || this.busy)
      await new Promise((r) => setTimeout(r, 20));
    this.memory.index.db?.close();
    this.s.close();
  }
  snapshot(): Snapshot {
    const s = this.s;
    const chats = s
      .all("chat")
      .map(sanitize)
      .sort(
        (a, b) =>
          Number(b.id === "main") - Number(a.id === "main") ||
          Number(!!b.pinned) - Number(!!a.pinned) ||
          (b.activity || b.created) - (a.activity || a.created),
      );
    return {
      chats,
      tasks: s.all("task"),
      topics: s.all("topic"),
      files: s.all("file", undefined, 300),
      memoryErrors: this.memory.files.errors.length,
      inbox: s.all("inbox", undefined, 300),
      schedules: s.all("schedule"),
      projects: s.all("project"),
      rules: s.all("rule"),
      skills: s.all("skill").map(sanitize),
      connectors: s.all("connector").map(sanitize),
      approvals: s.all("approval", undefined, 100),
      runs: s.currentRuns(80),
      operations: s
        .all("operation", undefined, 120)
        .map(
          ({ id, title, chat, status, runId, created, updated, repeated }) => ({
            id,
            title,
            chat,
            status,
            runId,
            repeated,
            created,
            updated,
          }),
        ),
      attempts: s.all("attempt", undefined, 80),
      intentions: s.all("intention"),
      usage: s.all("usage", undefined, 100),
      commitments: s.all("commitment"),
      preferences: s.prefs(),
      searchServices: this.search.services(),
      backends: this.runtime.installed(),
      workerBackends: this.runtime.workerBackends(),
      sandbox: this.skills.engine,
      providerNames: Object.fromEntries(
        this.runtime.catalog
          .getProviders()
          .map((provider) => [provider.id, provider.name]),
      ),
      keys: this.runtime.configured(),
      cursor: s.cursor(),
      live: [...this.live.values()],
    };
  }
  drain() {
    if (this.closed) return;
    let foreground = this.live.size;
    for (const msg of this.s.queue()) {
      if (foreground >= concurrency.foreground) break;
      if (!this.active.has(msg.chat)) {
        foreground++;
        void this.turn(msg).catch((e) => console.error(err(e)));
      }
    }
    let active = this.s.byStatus("task", "running").length;
    for (const task of this.s.byStatus("task", "queued")) {
      if (active >= concurrency.background) break;
      if (!this.active.has(task.id)) {
        active++;
        void this.background(task).catch((e) => console.error(err(e)));
      }
    }
  }
  async turn(m: Message) {
    const s = this.s;
    const scope = replyScope(this, m);
    const { chat, backend, interactive, readOnly } = scope;
    const ctrl = new AbortController();
    this.active.set(chat.id, ctrl);
    const run = s.tx(() => {
      s.updateMessage(m.id, "running");
      return s.put("run", {
        title: m.text.slice(0, 70),
        chat: chat.id,
        messageId: m.id,
        backend,
        status: "running",
      });
    });
    const stream = { id: run.id, chat: chat.id, text: "", messageId: m.id };
    this.live.set(chat.id, stream);
    try {
      ensure(!chat.archived, "聊天已归档");
      const inbound: Inbound = {
        readOnly,
        signal: ctrl.signal,
        run: (instructions) =>
          agentReply.call(this, m, run, ctrl, stream, scope, instructions),
      };
      await this.fire(
        m.chat,
        {
          id: m.id,
          kind: interactive ? "message.received" : "agent.requested",
          cause: m.meta.cause,
          correlationId: m.meta.correlationId,
          occurredAt: m.created,
          ambiguous:
            m.meta.candidates?.length && !/比较|对比|分别|各自/.test(m.text)
              ? m.meta.candidates
                  .map((id: string) => s.get(id)?.title)
                  .filter(Boolean)
              : undefined,
          messageId: m.id,
          text: m.text,
          source: m.source,
          topic: m.meta.topic,
          files: m.meta.files,
        },
        "event",
        inbound,
      );
      ctrl.signal.throwIfAborted();
      if (s.need(run.id).status === "running") {
        s.tx(() => {
          s.updateMessage(m.id, "done");
          s.patch(run.id, {
            status: "completed",
            backend: "tree",
            response: inbound.response,
          });
        });
      }
    } catch (e) {
      if (s.need(run.id).status !== "running") return;
      const stopped = ctrl.signal.aborted;
      const why = stopped ? "这次回复已停止。" : err(e);
      s.tx(() => {
        s.updateMessage(m.id, stopped ? "cancelled" : "failed");
        const reply = s.add(
          m.chat,
          "system",
          stream.text ? stream.text + "\n\n" + why : why,
          { replyTo: m.id, error: !stopped, runId: run.id },
        );
        s.patch(run.id, {
          status: stopped ? "cancelled" : "failed",
          response: reply.id,
          error: why,
        });
      });
    } finally {
      ctrl.abort();
      this.steering.delete(run.id);
      for (const row of s.queue("steering"))
        if (row.meta.steerRun === run.id)
          s.updateMessage(row.id, "queued", { steerRun: null });
      this.live.delete(m.chat);
      this.active.delete(m.chat);
      s.emit("run.settled", m.chat, run.id);
      setImmediate(() => this.drain());
    }
  }
  background = background;
  steering = new Map<string, (text: string, consumed: () => void) => void>();
  submit(chat: string, input: unknown, source: string, runId?: string) {
    const body = postMessage.parse(input);
    const target = runId ?? this.live.get(chat)?.id;
    const steer = body.mode === "steer" && target && this.steering.get(target);
    if (runId)
      ensure(this.live.get(chat)?.id === runId, "本次回复已经结束", 409);
    const ack = this.chats.send(chat, body, source);
    const m = this.s.msg(ack.messageId);
    if (
      steer &&
      m.status === "queued" &&
      !m.meta.steerRun &&
      !body.attachmentIds.length &&
      !body.replyTo &&
      m.meta.topic === this.s.msg(this.live.get(chat)!.messageId).meta.topic
    ) {
      const facts = eventFacts(this, chat, {
        id: m.id,
        kind: "message.received",
        source: m.source,
        text: m.text,
        topic: m.meta.topic,
        messageId: m.id,
        occurredAt: m.created,
      });
      const decision = this.tree.decide("event", facts.event.kind, chat, facts);
      if (
        !decision.selected.length &&
        decision.route === "model" &&
        !m.meta.candidates?.length &&
        !this.s.byStatus("approval", "pending", chat).length &&
        !this.tree
          .visibleRules(chat)
          .some(
            (rule) =>
              rule.enabled &&
              rule.spec.phase === "before_action" &&
              rule.spec.on === "agent_run",
          )
      ) {
        this.s.updateMessage(m.id, "steering", { steerRun: target });
        steer(m.text, () => {
          if (this.s.findMessage(m.id)?.status === "steering")
            this.s.tx(() => {
              this.s.updateMessage(m.id, "done", { runId: target });
              record(this, chat, facts, "model", []);
            });
        });
      }
    }
    this.drain();
    return {
      ...ack,
      delivery: this.s.msg(m.id).meta.steerRun ? "steering" : "queued",
    };
  }
}
