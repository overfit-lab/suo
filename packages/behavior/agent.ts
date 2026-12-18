import { externalProgress } from "../runtimes/progress.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { blackboard } from "../autonomy/index.ts";
import { Budget } from "../core/budget.ts";
import type { Suo } from "../core/index.ts";
import { registry } from "../tools/index.ts";
import type { Item, Message } from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";
export function replyScope(work: Suo, message: Message) {
  const chat = work.s.need(message.chat, "chat");
  return {
    chat,
    backend: chat.backend || work.s.prefs()["agent.default"],
    interactive: ["web", "cli"].includes(message.source),
    readOnly: isReadOnly(chat.permission),
  };
}
export async function agentReply(
  this: Suo,
  m: Message,
  run: Item,
  ctrl: AbortController,
  stream: { text: string },
  scope: ReturnType<typeof replyScope>,
  instructions?: string,
) {
  const s = this.s;
  const { chat, backend, interactive, readOnly } = scope;
  const current = replyScope(this, m);
  ensure(
    !current.chat.archived &&
      current.backend === backend &&
      current.chat.agentRevision === chat.agentRevision,
    "助手或权限已更新，请重新发起请求",
    409,
  );
  ensure(
    m.source !== "automation" || backend.startsWith("pi/"),
    "请在当前聊天中确认并发起请求",
    403,
  );
  const selection = {
    model: chat.model,
    effort: chat.effort,
    permission: interactive || readOnly ? chat.permission : null,
  };
  const budget = new Budget(
    s,
    run.id,
    chat.id,
    interactive ? "interactive" : "autonomous",
  );
  const decision = this.tree.decide("context", "message", m.chat, {
    ...blackboard(s, m.chat, Date.now(), true),
    event: m,
  });
  for (const { rule, result } of decision.selected) {
    this.tree.recordCooldowns(rule, m.chat, result.touched);
    s.patch(rule.id, { hits: (rule.hits || 0) + 1, lastHit: Date.now() });
  }
  const { saveHistory, ...ctx } = this.chats.context(
    m,
    decision.fields,
    decision.selected.flatMap(({ result }) =>
      result.plan.flatMap((node) => node.memory || []),
    ),
    backend.startsWith("pi/")
      ? this.runtime.piModel(backend).model.contextWindow
      : undefined,
  );
  const extra = decision.selected.flatMap((item) =>
    item.result.plan
      .map((node) => node.text)
      .filter((text): text is string => !!text),
  );
  const tools = registry(this, chat.id, run.id, ctrl.signal, {
    backend,
    limited: !interactive,
    budget,
    readOnly,
  });
  const project =
    tools.read &&
    !tools.read.external &&
    current.chat.projectId &&
    s.get(current.chat.projectId);
  const skills =
    tools.skill_run && !tools.skill_run.external
      ? s
          .byStatus("skill", "effective", chat.id)
          .filter((skill) => skill.enabled)
          .slice(-10)
          .map(({ id, title, description }) => ({
            id,
            title,
            description: description.slice(0, 200),
          }))
      : undefined;
  const context = {
    ...ctx,
    extra,
    instructions,
    skills,
    workspace: project
      ? {
          title: project.title,
          directory: project.binding ? project.directory : undefined,
        }
      : undefined,
  };
  s.patch(run.id, {
    context: {
      topic: ctx.topic?.title,
      sources: [
        ...new Set(
          [
            ...(ctx.topic?.decisions || []).map((item: any) => item.source),
            ...(ctx.history ?? []).map((row) => row.id),
          ].filter(Boolean),
        ),
      ],
      files: ctx.files.map((f) => f.title),
      size: JSON.stringify(context).length,
    },
  });
  const text = await this.runtime.run({
    runId: run.id,
    budget,
    saveHistory,
    onSteer: interactive
      ? (handler) => this.steering.set(run.id, handler)
      : undefined,
    backend,
    selection,
    allowWeb: interactive,
    input: m.text || "请查看附件",
    context,
    tools,
    signal: ctrl.signal,
    permission: (title, details) =>
      readOnly || !interactive
        ? Promise.resolve(false)
        : this.nativeApproval(
            chat.id,
            title,
            { runId: run.id, args: details },
            ctrl.signal,
          ),
    progress: externalProgress(s, run),
    delta: (delta) => {
      stream.text += delta;
      this.s.events.emit("delta", { chat: chat.id, id: run.id, delta });
    },
  });
  ctrl.signal.throwIfAborted();
  const files = s
    .all("file", chat.id)
    .filter((file) => file.runId === run.id)
    .map((file) => file.id);
  s.tx(() => {
    s.updateMessage(m.id, "done");
    const response = s.add(
      m.chat,
      "assistant",
      text,
      { replyTo: m.id, runId: run.id, topic: m.meta.topic, backend, files },
      backend,
    );
    s.patch(run.id, { status: "completed", response: response.id });
    if (chat.origin && m.source === "delegate")
      s.inbox(chat.origin, chat.title, text.slice(0, 320), {
        targetChat: chat.id,
      });
  });
}
