import { mainConversationId } from "../../contracts/conversation.ts";
import {
  saveEntry,
  removeEntry,
  restoreEntry,
  recordOutcome,
} from "../../scheduler/entries.ts";
import { cancelIntention, intend } from "../../autonomy/index.ts";
import { ensure } from "../../storage/index.ts";
import { isUserSource } from "../../contracts/index.ts";
import { taskView } from "../../tasks/index.ts";
import type { ActionHandler } from "./types.ts";
import { backend } from "./backend.ts";

export const taskActions: Record<string, ActionHandler> = {
  "intention.add": ({ core, conversationId, args }) =>
    intend(core.s, conversationId, args),
  "intention.cancel": ({
    core,
    conversationId,
    id,
    expectedRevision,
  }) =>
    cancelIntention(
      core.s,
      conversationId,
      id,
      expectedRevision || undefined,
    ),
  "task.add": async ({ core, conversationId, args }) => {
    if (typeof args.backend === "string") backend(core, args.backend);
    const task = await core.tasks.create(conversationId, args, {
      authority: "owner",
    });
    core.scheduleDrain();
    return taskView(task, core.s.prefs().timezone);
  },
  "task.control": ({ core, conversationId, args, id }) => {
    const task = core.s.need(id, "task");
    ensure(
      task.conversationId === conversationId,
      "请选择本对话的任务",
      403,
    );
    if (typeof args.backend === "string") backend(core, args.backend);
    const updated = core.tasks.control(
      id,
      String(args.operation ?? ""),
      args,
    );
    core.scheduleDrain();
    return taskView(updated, core.s.prefs().timezone);
  },
  remind: ({ core, conversationId, args }) =>
    saveEntry(core.s, conversationId, args, "owner"),
  "schedule.update": ({ core, need, args }) => {
    const row = need("schedule");
    return saveEntry(
      core.s,
      String(row.conversationId ?? mainConversationId),
      args,
      "owner",
      row,
    );
  },
  "schedule.delete": ({ core, need, conversationId }) =>
    removeEntry(core.s, need("schedule"), conversationId, "owner"),
  "schedule.restore": ({ core, need }) =>
    restoreEntry(core.s, need("schedule")),
  "schedule.outcome": ({ core, need, conversationId, args }) =>
    recordOutcome(
      core.s,
      need("schedule"),
      conversationId,
      "owner",
      Number(args.at),
      String(args.outcome ?? ""),
    ),
  stop: ({ core, conversationId, id }) => {
    core.stopTurn(conversationId, id || undefined);
    return { ok: true };
  },
  queue: ({ core, conversationId, args, id }) => {
    const message = core.s.msg(id);
    ensure(
      message.status === "queued" &&
        message.conversationId === conversationId &&
        message.role === "user" &&
        isUserSource(message.source),
      "该输入已开始",
      409,
    );
    if (args.cancel) return core.s.updateMessage(id, "cancelled");
    if (args.steer) {
      ensure(
        core.steerQueued(conversationId, id),
        "当前回复暂不支持插入，消息继续排队",
        409,
      );
      return core.s.msg(id);
    }
    const text = String(args.text ?? "").trim();
    ensure(text && text.length <= 65536, "请输入消息，最多 65536 字");
    return core.s.updateMessage(id, "queued", {}, text);
  },
};
