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
import type {
  AutomationSnapshot,
  CalendarSnapshot,
  ChannelRuntime,
  LibrarySnapshot,
  Message,
  ShellSnapshot,
  Snapshot,
  WebSettingsSnapshot,
  WorkSnapshot,
} from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";
import { closeSshHosts } from "../host/ssh.ts";
const foregroundLimit = 6;

export class Suo extends Life {
  channels: Record<string, ChannelRuntime> = {};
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
    this.runtime.close();
    closeSshHosts(this.s);
    const deadline = Date.now() + 15_000;
    while ((this.active.size || this.busy) && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 20));
    this.memory.index.db?.close();
    this.s.close();
  }
  shell(): ShellSnapshot {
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
    const activeTaskCount = s
      .all("task")
      .filter(
        (task) => !["completed", "done", "cancelled"].includes(task.status),
      ).length;
    return {
      chats,
      inbox: inboxCounts(s),
      approvals: s.byStatus("approval", "pending"),
      projects: s.all("project").map((p) => ({
        ...p,
        latestCheck: p.binding ? checks.get(p.binding) : undefined,
      })),
      preferences: s.prefs(),
      backends: this.runtime.installed(),
      workerBackends: this.runtime.workerBackends(),
      providerNames: Object.fromEntries(
        this.runtime.catalog
          .getProviders()
          .map((provider) => [provider.id, provider.name]),
      ),
      keys: this.runtime.configured(),
      activeTaskCount,
      cursor: s.cursor(),
    };
  }
  work(): WorkSnapshot {
    const s = this.s;
    return {
      tasks: s.all("task"),
      attempts: s.all("attempt", undefined, 80),
      commitments: s.all("commitment"),
      intentions: s.all("intention"),
    };
  }
  calendar(): CalendarSnapshot {
    const s = this.s;
    return {
      schedules: s.all("schedule"),
      occurrences: s.all("occurrence"),
      timeline: timeline(s),
    };
  }
  library(): LibrarySnapshot {
    const s = this.s;
    return {
      files: s.all("file", undefined, 300),
      snapshots: snapshotList(s),
      norms: visibleNorms(s),
      memoryErrors: this.memory.files.errors.length,
    };
  }
  automation(): AutomationSnapshot {
    const s = this.s;
    return {
      rules: s.all("rule"),
      skills: s.all("skill").map(sanitize),
      connectors: s.all("connector").map((row) => this.mcp.summary(row)),
    };
  }
  webSettings(): WebSettingsSnapshot {
    return {
      searchServices: this.search.services(),
    };
  }
  snapshot(): Snapshot {
    return {
      ...this.shell(),
      ...this.work(),
      ...this.calendar(),
      ...this.library(),
      ...this.automation(),
      ...this.webSettings(),
      channels: Object.fromEntries(
        Object.entries(this.channels).map(([name, channel]) => [
          name,
          channel.status(),
        ]),
      ),
      feeds: this.feeds.list(),
      email: this.email.status(),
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
    let foreground = this.live.size;
    const queued = this.s
      .queue()
      .sort(
        (left, right) =>
          Number(!!left.meta.taskReport) - Number(!!right.meta.taskReport),
      );
    for (const msg of queued) {
      if (foreground >= foregroundLimit) break;
      if (!this.live.has(msg.chat)) {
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
    // Yield so callers like submit() observe the synchronous running transition
    // while behavior-tree evaluation and model calls run asynchronously.
    await Promise.resolve();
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
                false,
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
      this.active.delete(run.id);
      this.live.delete(m.chat);
      s.emit("run.settled", m.chat, run.id);
      this.scheduleDrain();
    }
  }
  background = background;
  stopTurn(chat: string, id = this.live.get(chat)?.id) {
    if (id === undefined) return;
    const live = this.live.get(chat);
    ensure(live?.id === id, "本次回复已经结束", 409);
    this.active.get(id)?.abort();
  }
  steerQueued(chat: string, messageId: string, runId?: string) {
    const target = runId ?? this.live.get(chat)?.id;
    const steer = target && this.steering.get(target);
    if (!steer) return false;
    const m = this.s.msg(messageId);
    return withMessageProject(this.s, m, () => {
      if (
        m.status !== "queued" ||
        m.meta.steerRun ||
        m.meta.replyTo ||
        (m.meta.projectId ?? this.s.need(chat).projectId) !==
          this.s.need(target).projectId
      )
        return false;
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
      const decision = this.tree.decide("event", facts.event.kind, chat, facts);
      if (
        decision.selected.length ||
        decision.route !== "agent" ||
        this.s.need(target).backend !==
          (decision.agent ?? replyScope(this, m).backend) ||
        this.s
          .byStatus("approval", "pending", chat)
          .some((row) => row.details?.runId === target) ||
        this.tree
          .rules()
          .some(
            (rule) =>
              rule.enabled &&
              rule.spec.phase === "before_action" &&
              rule.spec.on === "agent_run",
          )
      )
        return false;
      this.s.updateMessage(m.id, "steering", { steerRun: target });
      const files = (m.meta.files ?? []).map((id: string) => ({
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
      return true;
    });
  }
  submit(chat: string, input: unknown, source: string, runId?: string) {
    const body = postMessage.parse(input);
    if (runId)
      ensure(this.live.get(chat)?.id === runId, "本次回复已经结束", 409);
    const ack = this.chats.send(chat, body, source);
    if (body.mode === "steer") this.steerQueued(chat, ack.messageId, runId);
    const row = this.s.msg(ack.messageId);
    const canStartNow =
      row.status === "queued" &&
      !this.live.has(chat) &&
      this.live.size < foregroundLimit &&
      !this.s
        .queue()
        .some((m) => m.chat === chat && m.id !== row.id && m.seq < row.seq);
    if (canStartNow) {
      void this.turn(row).catch((e) => console.error(err(e)));
    }
    this.scheduleDrain();
    const current = this.s.msg(ack.messageId);
    const activeRunId =
      current.status === "running" ? this.live.get(chat)?.id : undefined;
    return {
      ...ack,
      delivery: current.meta.steerRun
        ? ("steering" as const)
        : current.status === "running"
          ? ("running" as const)
          : ("queued" as const),
      ...(activeRunId ? { runId: activeRunId } : {}),
      message: { ...current, reference: this.chats.reference(current) },
    };
  }
}
