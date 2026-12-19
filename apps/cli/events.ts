import { setTimeout as delay } from "node:timers/promises";
import type { Interface } from "node:readline/promises";
import type { Message } from "../../packages/contracts/index.ts";

export async function followChat(
  connection: { url: string; token: string },
  request: (path: string) => Promise<any>,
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
    const runId = message.meta.runId;
    console.log(
      message.meta.batchResult
        ? `已完成 · ${message.meta.batchResult}  /task show ${message.meta.task}`
        : message.text.slice(printed.get(runId) ?? 0),
    );
    printed.delete(runId);
    redraw();
  }
  while (!signal.aborted) {
    try {
      const response = await fetch(
        `${connection.url}/api/v1/events?cursor=${cursor}`,
        {
          headers: { authorization: `Bearer ${connection.token}` },
          signal,
        },
      );
      if (!response.ok || !response.body) throw new Error("请重新连接服务");
      let buffer = "";
      for await (const chunk of response.body.pipeThrough(
        new TextDecoderStream(),
      )) {
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop()!;
        for (const frame of frames) {
          const data = frame
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (!data) continue;
          const event = JSON.parse(data.slice(6));
          if (event.type === "refresh") {
            const page = await request("conversations/main/messages?limit=250");
            for (const row of page.messages) show(row);
          } else if (event.chat === "main") {
            if (event.type === "message.done") {
              const { msg } = await request("messages/" + event.ref);
              show(msg);
            } else if (
              event.type === "approval.created" ||
              event.type === "approval.forwarded"
            ) {
              console.error(
                `\n有操作需要确认，输入 /approve ${event.ref} 查看并处理`,
              );
              redraw();
            } else if (event.delta) {
              process.stdout.write(event.delta);
              printed.set(
                event.id,
                (printed.get(event.id) ?? 0) + event.delta.length,
              );
            }
          }
          if (typeof event.id === "number") cursor = event.id;
        }
      }
    } catch (error) {
      if (signal.aborted) break;
      console.error((error as Error).message);
    }
    await delay(1000, undefined, { signal }).catch(() => {});
  }
}
