import {
  saveEntry,
  removeEntry,
  restoreEntry,
  recordOutcome,
} from "../../scheduler/entries.ts";
import { cancelIntention, intend } from "../../autonomy/index.ts";
import { ensure } from "../../storage/index.ts";
import { isUserSource } from "../../contracts/index.ts";
import type { ActionHandler } from "./types.ts";
import { backend } from "./backend.ts";

export const taskActions: Record<string, ActionHandler> = {
  "intention.add": ({ core, chat, args }) => intend(core.s, chat, args),
  "intention.cancel": ({ core, chat, id, expectedRevision }) =>
    cancelIntention(core.s, chat, id, expectedRevision),
  "task.add": ({ core, chat, args }) => {
    if (args.backend) backend(core, args.backend);
    return core.task(chat, args.title, args);
  },
  "task.control": ({ core, chat, args, id }) => {
    ensure(core.s.need(id, "task").chat === chat, "请选择本聊天的任务", 403);
    if (args.backend) backend(core, args.backend);
    return core.controlTask(id, args.operation, args);
  },
  remind: ({ core, chat, args }) => {
    if (args.meeting)
      return core.meeting(
        chat,
        args.title,
        args.at,
        Number(args.duration ?? 30),
        args.zone,
        args.note,
        args.until,
      );
    return saveEntry(core.s, chat, args, "owner");
  },
  "schedule.update": ({ core, need, args }) => {
    const row = need("schedule");
    return saveEntry(core.s, row.chat, args, "owner", row);
  },
  "schedule.delete": ({ core, need, chat }) =>
    removeEntry(core.s, need("schedule"), chat, "owner"),
  "schedule.restore": ({ core, need }) =>
    restoreEntry(core.s, need("schedule")),
  "schedule.outcome": ({ core, need, chat, args }) =>
    recordOutcome(
      core.s,
      need("schedule"),
      chat,
      "owner",
      args.at,
      args.outcome,
    ),
  stop: ({ core, chat, id }) => {
    core.stopTurn(chat, id);
    return { ok: true };
  },
  queue: ({ core, chat, args, id }) => {
    const message = core.s.msg(id);
    ensure(
      message.status === "queued" &&
        message.chat === chat &&
        message.role === "user" &&
        isUserSource(message.source),
      "该输入已开始",
      409,
    );
    if (args.cancel) return core.s.updateMessage(id, "cancelled");
    if (args.sendNow) {
      const row = core.s.updateMessage(id, "queued", {
        priority: core.s.cursor() + 1,
      });
      core.stopTurn(chat);
      core.scheduleDrain();
      return row;
    }
    const text = args.text?.trim();
    ensure(text && text.length <= 65536, "请输入消息，最多 65536 字");
    return core.s.updateMessage(id, "queued", {}, text);
  },
};
