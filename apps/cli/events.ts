import { setTimeout as delay } from "node:timers/promises";
import type { Interface } from "node:readline/promises";
import type { Message } from "../../packages/contracts/index.ts";
import type { DeltaEvent, ServerEvent } from "../../packages/contracts/events.ts";
import type { Client } from "./client.ts";
import { readSse } from "./sse.ts";

interface Feed {
  messages: Message[];
}

export async function followChat(
  client: Client,
  rl: Interface,
  cursor: number,
  seq: number,
  signal: AbortSignal,
) {
  const redraw = () => {
    if (process.stderr.isTTY) rl.prompt(true);
  };
  const printed = new Map<string, number>();
  function show(message: Message) {
    if (
      message.seq <= seq ||
      message.status !== "done" ||
      message.role === "user" ||
      message.meta.taskReport
    )
      return;
    seq = message.seq;
    const runId = String(message.meta.runId ?? "");
    console.log(message.text.slice(printed.get(runId) ?? 0));
    printed.delete(runId);
    redraw();
  }
  while (!signal.aborted) {
    try {
      const response = await client.events(cursor, signal);
      if (!response.ok || !response.body) throw new Error("请重新连接服务");
      for await (const frame of readSse(response.body)) {
        const raw = JSON.parse(frame.data) as
          | ServerEvent
          | DeltaEvent
          | { type?: string; id?: number };
        if (frame.event === "delta") {
          const delta = raw as DeltaEvent;
          if (delta.conversationId === "main") {
            process.stdout.write(delta.delta);
            printed.set(
              delta.id,
              (printed.get(delta.id) ?? 0) + delta.delta.length,
            );
          }
          continue;
        }
        if (frame.event !== "changes") continue;
        const event = raw as ServerEvent;
        if (typeof event.id === "number") cursor = Math.max(cursor, event.id);
        if (event.type === "refresh") {
          const page = await client.get<Feed>("conversations/main/messages", {
            limit: 250,
          });
          for (const row of page.messages) show(row);
          continue;
        }
        if (event.conversationId !== "main") continue;
        if (event.type === "run.settled" && event.ref) {
          printed.delete(event.ref);
        } else if (event.type === "message.done" && event.ref) {
          const { msg } = await client.get<{ msg: Message }>(
            "messages/" + event.ref,
          );
          show(msg);
        } else if (
          ["message.failed", "message.cancelled", "message.interrupted"].includes(
            event.type,
          ) &&
          event.ref
        ) {
          const { msg } = await client.get<{ msg: Message }>(
            "messages/" + event.ref,
          );
          if (msg.meta.runId) printed.delete(String(msg.meta.runId));
        } else if (
          event.type === "approval.created" ||
          event.type === "approval.forwarded"
        ) {
          console.error(
            `\n有操作需要确认，输入 /approve ${event.ref} 查看并处理`,
          );
          redraw();
        }
      }
    } catch (error) {
      if (signal.aborted) break;
      console.error(error instanceof Error ? error.message : String(error));
    }
    await delay(1000, undefined, { signal }).catch(() => {});
  }
}
