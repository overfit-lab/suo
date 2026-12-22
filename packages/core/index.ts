import { snapshotList } from "../policy/snapshots.ts";
import { visibleNorms } from "../policy/norms.ts";
import { timeline, heartbeat } from "../scheduler/timeline.ts";
import { inboxCounts } from "./inbox.ts";
import { rememberTurn } from "../learning/state.ts";
import { reportsFor } from "../tasks/reports.ts";
import { agentReply, replyScope } from "./agent.ts";
import { primaryRunContext } from "../execution/context.ts";
import { runSubagent } from "../execution/subagentRun.ts";
import { eventFacts, record } from "../events/index.ts";
import { type Inbound } from "../behavior/execute.ts";
import { postMessage } from "../contracts/index.ts";
import { Life, err } from "./life.ts";
import { sanitize } from "../conversations/index.ts";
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
      void this.poll().catch((error) => console.error(err(error)));
    }, 1000);
    this.timer.unref();
    this.drain();
    for (const channel of Object.values(this.channels))
      void Promise.resolve(channel.start()).catch((error) =>
        console.error(err(error)),
      );
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const channel of Object.values(this.channels))
      await Promise.resolve(channel.stop()).catch((error) =>
        console.error(err(error)),
      );
    for (const ctrl of this.active.values()) ctrl.abort();
    for (const id of this.mcp.pool.keys()) await this.mcp.close(id);
    await this.watcher.close();
    this.runtime.close();
    closeSshHosts(this.s);
    const deadline = Date.now() + 15_000;
    while ((this.active.size || this.busy) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    this.memory.index.db?.close();
    this.s.close();
  }
  shell(): ShellSnapshot {
    const s = this.s;
    const conversations = s
      .all("conversation")
      .map(sanitize)
      .sort(
        (left, right) =>
          Number(right.id === "main") - Number(left.id === "main") ||
          Number(!!right.pinned) - Number(!!left.pinned) ||
          (right.activity || right.created) - (left.activity || left.created),
      );
    const checks = new Map<string, (typeof conversations)[number]>();
    for (const row of s.all("check", undefined, 300))
      if (!checks.has(row.binding)) checks.set(row.binding, row);
    const activeTaskCount = s
      .all("task")
      .filter(
        (task) =>
          !["completed", "failed", "cancelled"].includes(task.status),
      ).length;
    return {
      conversations,
      inbox: inboxCounts(s),
      approvals: s.byStatus("approval", "pending"),
      projects: s.all("project").map((project) => ({
        ...project,
        latestCheck: project.binding ? checks.get(project.binding) : undefined,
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
    return { searchServices: this.search.services() };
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
    for (const message of queued) {
      if (foreground >= foregroundLimit) break;
      if (!this.live.has(message.conversationId)) {
        if (
          message.meta.taskReport &&
          reportsFor(
            this.s,
            message.conversationId,
            message.meta.taskReport,
          ).length !== message.meta.taskReport.length
        ) {
          this.s.updateMessage(message.id, "cancelled");
          continue;
        }
        foreground++;
        void this.turn(message).catch((error) => console.error(err(error)));
      }
    }
    const acquire = this.taskSlots.admission(this.s);
    for (const task of this.s.byStatus("task", "queued")) {
      if (
        task.originRunId &&
        this.s.get(String(task.originRunId))?.status === "running"
      )
        continue;
      if (!this.active.has(task.id) && acquire(task))
        void this.tasks
          .background(task)
          .catch((error) => console.error(err(error)));
    }
    for (const run of this.s.byStatus("run", "queued")) {
      if (run.role !== "subagent" || this.active.has(run.id)) continue;
      void runSubagent(this, run).catch((error) =>
        console.error(err(error)),
      );
    }
  }
  turn(message: Message) {
    return this.runTurn(message);
  }
  private async runTurn(message: Message) {
    const s = this.s;
    const scope = replyScope(this, message);
    const conversation = scope.conversation;
    const controller = new AbortController();
    const run = s.tx(() => {
      s.updateMessage(message.id, "running");
      return s.put("run", {
        role: "primary",
        conversationId: conversation.id,
        messageId: message.id,
        projectId: conversation.projectId,
        workspaceId: conversation.workspaceId,
        title: message.text.slice(0, 70),
        status: "running",
        backend: scope.backend,
      });
    });
    const runContext = primaryRunContext(this, conversation.id, {
      runId: run.id,
      message,
    });
    s.patchQuiet(run.id, {
      projectId: runContext.projectId,
      workspaceId: runContext.workspace?.id,
      authority: runContext.authority,
      mode: runContext.mode,
      capability: runContext.capability,
      source: message.source,
    });
    const stream = {
      id: run.id,
      conversationId: conversation.id,
      text: "",
      messageId: message.id,
    };
    this.active.set(run.id, controller);
    this.live.set(conversation.id, stream);
    await Promise.resolve();
    try {
      ensure(!conversation.archived, "Conversation is archived");
      const inbound: Inbound = {
        readOnly: scope.readOnly || runContext.authority === "other",
        signal: controller.signal,
        runContext,
        agent: message.source === "automation" ? message.meta.agent : undefined,
        model: message.source === "automation" ? message.meta.model : undefined,
        effort: message.source === "automation" ? message.meta.effort : undefined,
        fallback: scope.backend,
        run: async (agent, instructions, signal, branch, model, effort) => {
          const response = await agentReply(
            this,
            message,
            run,
            runContext,
            signal,
            stream,
            {
              backend: agent ?? scope.backend,
              instructions,
              branch,
              model,
              effort,
              isolated: !!branch,
            },
          );
          inbound.response = response?.id;
          return response?.text;
        },
      };
      await this.fire(
        conversation.id,
        {
          id: message.id,
          kind: scope.interactive ? "message.received" : "agent.requested",
          projectId: runContext.projectId ?? undefined,
          cause: message.meta.cause,
          correlationId: message.meta.correlationId,
          occurredAt: message.created,
          messageId: message.id,
          standalone:
            scope.interactive &&
            !message.meta.separate &&
            !message.meta.replyTo &&
            !message.meta.reference &&
            !message.meta.files?.length,
          text: message.text,
          source: message.source,
          files: message.meta.files,
        },
        "event",
        inbound,
      );
      controller.signal.throwIfAborted();
      if (s.need(run.id).status === "running") {
        s.tx(() => {
          s.updateMessage(message.id, "done");
          s.patch(run.id, {
            status: "completed",
            response: inbound.response,
          });
          if (scope.interactive && !scope.readOnly && runContext.authority === "owner")
            rememberTurn(s, s.msg(message.id), s.need(run.id));
        });
      }
    } catch (error) {
      if (s.need(run.id).status !== "running") return;
      const stopped =
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError");
      const why = stopped ? "这次回复已停止。" : err(error);
      s.tx(() => {
        s.updateMessage(message.id, stopped ? "cancelled" : "failed");
        const reply = s.add(
          conversation.id,
          "system",
          stream.text ? stream.text + "\n\n" + why : why,
          { replyTo: message.id, error: !stopped, runId: run.id },
        );
        s.patch(run.id, {
          status: stopped ? "cancelled" : "failed",
          response: reply.id,
          error: why,
        });
      });
    } finally {
      controller.abort();
      this.steering.delete(run.id);
      for (const row of s.queue("steering"))
        if (row.meta.steerRun === run.id)
          s.updateMessage(row.id, "queued", { steerRun: null });
      this.active.delete(run.id);
      this.live.delete(conversation.id);
      s.emit("run.settled", conversation.id, run.id);
      this.scheduleDrain();
    }
  }
  stopTurn(conversationId: string, id = this.live.get(conversationId)?.id) {
    if (id === undefined) return;
    const live = this.live.get(conversationId);
    ensure(live?.id === id, "本次回复已经结束", 409);
    this.active.get(id)?.abort();
  }
  steerQueued(conversationId: string, messageId: string, runId?: string) {
    const target = runId ?? this.live.get(conversationId)?.id;
    const steer = target && this.steering.get(target);
    if (!steer) return false;
    const message = this.s.msg(messageId);
    if (
      message.status !== "queued" ||
      message.meta.steerRun ||
      message.meta.replyTo ||
      message.conversationId !== conversationId ||
      this.s.need(target).conversationId !== conversationId
    )
      return false;
    const facts = eventFacts(this, conversationId, {
      id: message.id,
      kind: "message.received",
      source: message.source,
      text: message.text,
      files: message.meta.files,
      messageId: message.id,
      occurredAt: message.created,
    });
    const decision = this.tree.decide(
      "event",
      facts.event.kind,
      conversationId,
      facts,
    );
    if (
      decision.selected.length ||
      decision.route !== "agent" ||
      this.s.need(target).backend !==
        (decision.agent ?? replyScope(this, message).backend) ||
      this.s
        .byStatus("approval", "pending", conversationId)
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
    this.s.updateMessage(message.id, "steering", { steerRun: target });
    const files = (message.meta.files ?? []).map((id: string) => ({
      id,
      title: this.s.need(id, "file").title,
    }));
    steer(
      files.length
        ? `${message.text}\n[Attachments]\n${JSON.stringify(files)}`
        : message.text,
      () => {
        if (this.s.findMessage(message.id)?.status === "steering")
          this.s.tx(() => {
            this.s.updateMessage(message.id, "done", { runId: target });
            record(this, conversationId, facts, "agent", []);
          });
      },
    );
    return true;
  }
  submit(conversationId: string, input: unknown, source: string, runId?: string) {
    const body = postMessage.parse(input);
    if (runId)
      ensure(
        this.live.get(conversationId)?.id === runId,
        "本次回复已经结束",
        409,
      );
    const ack = this.conversations.send(conversationId, body, source);
    if (body.mode === "steer") this.steerQueued(conversationId, ack.messageId, runId);
    const row = this.s.msg(ack.messageId);
    const canStartNow =
      row.status === "queued" &&
      !this.live.has(conversationId) &&
      this.live.size < foregroundLimit &&
      !this.s
        .queue()
        .some(
          (message) =>
            message.conversationId === conversationId &&
            message.id !== row.id &&
            message.seq < row.seq,
        );
    if (canStartNow)
      void this.turn(row).catch((error) => console.error(err(error)));
    this.scheduleDrain();
    const current = this.s.msg(ack.messageId);
    const activeRunId =
      current.status === "running"
        ? this.live.get(conversationId)?.id
        : undefined;
    return {
      ...ack,
      delivery: current.meta.steerRun
        ? ("steering" as const)
        : current.status === "running"
          ? ("running" as const)
          : ("queued" as const),
      ...(activeRunId ? { runId: activeRunId } : {}),
      message: {
        ...current,
        reference: this.conversations.reference(current),
      },
    };
  }
}
