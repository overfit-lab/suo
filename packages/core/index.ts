import {
  checkMessageProject,
  withMessageProject,
} from "../context/projectScope.ts";
import { snapshotList } from "../permissions/snapshots.ts";
import { visibleNorms } from "../permissions/norms.ts";
import { timeline, heartbeat } from "../scheduler/timeline.ts";
import { inboxCounts } from "./inbox.ts";
import { rememberTurn } from "../learning/state.ts";
import { background } from "../tasks/background.ts";
import { reportsFor } from "../tasks/reports.ts";
import { agentReply, branchReply, replyScope } from "./agent.ts";
import { eventFacts, record } from "../events/index.ts";
import { type Inbound } from "../behavior/execute.ts";
import { postMessage } from "../contracts/index.ts";
import { Life, err } from "./life.ts";
import { sanitize } from "../context/index.ts";
import type { ChannelRuntime, Message, Snapshot } from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";
import { closeSshHosts } from "../host/ssh.ts";
const foregroundLimit = 6;

export class Suo extends Life {
  channels: Record<string, ChannelRuntime> = {};
  turns = new Map<
    string,
    {
      ctrl: AbortController;
      stream: { id: string; chat: string; text: string; messageId: string };
    }
  >();
  drainScheduled = false;
  start() {
    this.recover();
    heartbeat(this.s, Date.now());
    this.timer = setInterval(() => {
      heartbeat(this.s, Date.now());
      this.drain();
      void this.poll().catch((e) => console.error(err(e)));
    }, 1000);
    this.timer.unref();
    this.drain();
    for (const channel of Object.values(this.channels))
      void Promise.resolve(channel.start()).catch((e) => console.error(err(e)));
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const channel of Object.values(this.channels))
      await Promise.resolve(channel.stop()).catch((e) => console.error(err(e)));
    for (const ctrl of this.active.values()) ctrl.abort();
    for (const id of this.mcp.pool.keys()) await this.mcp.close(id);
    await this.watcher.close();
    closeSshHosts(this.s);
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
    const checks = new Map<string, (typeof chats)[number]>();
    for (const row of s.all("check", undefined, 300))
      if (!checks.has(row.binding)) checks.set(row.binding, row);
    return {
      chats,
      tasks: s.all("task"),
      files: s.all("file", undefined, 300),
      memoryErrors: this.memory.files.errors.length,
      inbox: inboxCounts(s),
      schedules: s.all("schedule"),
      occurrences: s.all("occurrence"),
      timeline: timeline(s),
      snapshots: snapshotList(s),
      norms: visibleNorms(s),
      projects: s.all("project").map((p) => ({
        ...p,
        latestCheck: p.binding ? checks.get(p.binding) : undefined,
      })),
      rules: s.all("rule"),
      skills: s.all("skill").map(sanitize),
      connectors: s.all("connector").map((row) => this.mcp.summary(row)),
      approvals: s.byStatus("approval", "pending"),
      attempts: s.all("attempt", undefined, 80),
      intentions: s.all("intention"),
      commitments: s.all("commitment"),
      preferences: s.prefs(),
      channels: Object.fromEntries(
        Object.entries(this.channels).map(([name, channel]) => [
          name,
          channel.status(),
        ]),
      ),
      feeds: this.feeds.list(),
      email: this.email.status(),
      searchServices: this.search.services(),
      backends: this.runtime.installed(),
      workerBackends: this.runtime.workerBackends(),
      providerNames: Object.fromEntries(
        this.runtime.catalog
          .getProviders()
          .map((provider) => [provider.id, provider.name]),
      ),
      keys: this.runtime.configured(),
      cursor: s.cursor(),
    };
  }
  scheduleDrain() {
    if (this.closed || this.drainScheduled) return;
    this.drainScheduled = true;
    setImmediate(() => {
      this.drainScheduled = false;
      this.drain();
    });
  }
  drain() {
    if (this.closed) return;
    let foreground = this.turns.size;
    const queued = this.s
      .queue()
      .sort(
        (left, right) =>
          (right.meta.priority ?? 0) - (left.meta.priority ?? 0) ||
          Number(!!left.meta.taskReport) - Number(!!right.meta.taskReport),
      );
    for (const msg of queued) {
      if (foreground >= foregroundLimit) break;
      if (!msg.meta.waitForTurn || !this.live.has(msg.chat)) {
        if (
          msg.meta.taskReport &&
          reportsFor(this.s, msg.chat, msg.meta.taskReport).length !==
            msg.meta.taskReport.length
        ) {
          this.s.updateMessage(msg.id, "cancelled");
          continue;
        }
        foreground++;
        void this.turn(msg).catch((e) => console.error(err(e)));
      }
    }
    const acquire = this.taskSlots.admission(this.s);
    for (const task of this.s.byStatus("task", "queued")) {
      if (task.batchId && this.s.get(task.batchId)?.status === "running")
        continue;
      if (!this.active.has(task.id) && acquire(task)) {
        void this.background(task).catch((e) => console.error(err(e)));
      }
    }
  }
  turn(m: Message) {
    return withMessageProject(this.s, m, () => this.runTurn(m));
  }
  private async runTurn(m: Message) {
    const s = this.s;
    const scope = replyScope(this, m);
    const { chat, backend, interactive, readOnly } = scope;
    const ctrl = new AbortController();
    const concurrent = this.live.has(chat.id);
    const run = s.tx(() => {
      s.updateMessage(m.id, "running");
      return s.put("run", {
        title: m.text.slice(0, 70),
        chat: chat.id,
        messageId: m.id,
        projectId: chat.projectId,
        backend,
        status: "running",
      });
    });
    const stream = { id: run.id, chat: chat.id, text: "", messageId: m.id };
    this.active.set(run.id, ctrl);
    this.live.set(chat.id, stream);
    this.turns.set(run.id, { ctrl, stream });
    try {
      ensure(!chat.archived, "聊天已归档");
      checkMessageProject(s, m);
      const inbound: Inbound = {
        readOnly,
        signal: ctrl.signal,
        agent: m.source === "automation" ? m.meta.agent : undefined,
        model: m.source === "automation" ? m.meta.model : undefined,
        effort: m.source === "automation" ? m.meta.effort : undefined,
        fallback: backend,
        run: async (agent, instructions, signal, branch, model, effort) => {
          const reply = branch
            ? await branchReply(
                this,
                m,
                agent,
                signal,
                instructions,
                run.id,
                branch,
                model,
                effort,
              )
            : await agentReply.call(
                this,
                m,
                run,
                signal,
                stream,
                scope,
                agent,
                instructions,
                concurrent,
                model,
                effort,
              );
          inbound.response = reply?.id;
          return reply?.text;
        },
      };
      await this.fire(
        m.chat,
        {
          id: m.id,
          kind: interactive ? "message.received" : "agent.requested",
          projectId: chat.projectId,
          cause: m.meta.cause,
          correlationId: m.meta.correlationId,
          occurredAt: m.created,
          messageId: m.id,
          standalone:
            interactive &&
            !m.meta.separate &&
            !m.meta.replyTo &&
            !m.meta.reference &&
            !m.meta.files?.length,
          text: m.text,
          source: m.source,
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
            backend: s.need(run.id).response ? s.need(run.id).backend : "tree",
            response: inbound.response,
          });
          if (
            interactive &&
            !readOnly &&
            chat.projectId === s.need(m.chat).projectId
          )
            rememberTurn(s, s.msg(m.id), s.need(run.id));
        });
      }
    } catch (e) {
      if (s.need(run.id).status !== "running") return;
      const stopped =
        ctrl.signal.aborted || (e instanceof Error && e.name === "AbortError");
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
      this.turns.delete(run.id);
      this.active.delete(run.id);
      if (this.live.get(m.chat) === stream) {
        const prior = [...this.turns.values()].findLast(
          (turn) => turn.stream.chat === m.chat,
        );
        if (prior) this.live.set(m.chat, prior.stream);
        else this.live.delete(m.chat);
      }
      s.emit("run.settled", m.chat, run.id);
      this.scheduleDrain();
    }
  }
  background = background;
  stopTurn(chat: string, id = this.live.get(chat)?.id) {
    if (id === undefined) return;
    const turn = this.turns.get(id);
    ensure(turn?.stream.chat === chat, "本次回复已经结束", 409);
    turn.ctrl.abort();
  }
  submit(chat: string, input: unknown, source: string, runId?: string) {
    const body = postMessage.parse(input);
    const target = runId ?? this.live.get(chat)?.id;
    const steer = body.mode === "steer" && target && this.steering.get(target);
    if (runId)
      ensure(this.live.get(chat)?.id === runId, "本次回复已经结束", 409);
    const ack = this.chats.send(chat, body, source);
    const m = this.s.msg(ack.messageId);
    return withMessageProject(this.s, m, () => {
      if (
        steer &&
        m.status === "queued" &&
        !m.meta.steerRun &&
        !body.replyTo &&
        (m.meta.projectId ?? this.s.need(chat).projectId) ===
          this.s.need(target).projectId
      ) {
        const facts = eventFacts(this, chat, {
          id: m.id,
          kind: "message.received",
          projectId: m.meta.projectId,
          source: m.source,
          text: m.text,
          files: m.meta.files,
          messageId: m.id,
          occurredAt: m.created,
        });
        const decision = this.tree.decide(
          "event",
          facts.event.kind,
          chat,
          facts,
        );
        if (
          !decision.selected.length &&
          decision.route === "agent" &&
          this.s.need(target).backend ===
            (decision.agent ?? replyScope(this, m).backend) &&
          !this.s
            .byStatus("approval", "pending", chat)
            .some((row) => row.details?.runId === target) &&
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
          const files = body.attachmentIds.map((id) => ({
            id,
            title: this.s.need(id, "file").title,
          }));
          steer(
            files.length
              ? `${m.text}\n[Attachments]\n${JSON.stringify(files)}`
              : m.text,
            () => {
              if (this.s.findMessage(m.id)?.status === "steering")
                this.s.tx(() => {
                  this.s.updateMessage(m.id, "done", { runId: target });
                  record(this, chat, facts, "agent", []);
                });
            },
          );
        }
      }
      this.scheduleDrain();
      const row = this.s.msg(m.id);
      return {
        ...ack,
        delivery: row.meta.steerRun ? "steering" : "queued",
        message: { ...row, reference: this.chats.reference(row) },
      };
    });
  }
}
