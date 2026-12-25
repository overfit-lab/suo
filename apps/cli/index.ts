#!/usr/bin/env node
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface, type Interface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Message } from "../../packages/contracts/index.ts";
import type { ServerEvent } from "../../packages/contracts/events.ts";
import { Client, CliError } from "./client.ts";
import { readSse } from "./sse.ts";
import { followChat } from "./events.ts";
import {
  showHelp,
  startCommand,
  statusCommand,
  stopCommand,
  stopLearningCommand,
  webCommand,
} from "./help.ts";

const home = resolve(process.env.SUO_HOME || join(homedir(), ".suo"));

interface Connection {
  client: Client;
  url: string;
}

interface MessageReceipt {
  messageId: string;
  seq: number;
  conversationId: string;
  eventCursor: number;
  delivery: "running" | "queued" | "steering";
  runId?: string;
}

interface CommandResult {
  text?: string;
  open?: string;
  confirm?: boolean;
  hash?: string;
  revision?: number;
}

interface MessageThread {
  msg: Message;
  run?: { status: string; error?: string | null };
  response?: Message | null;
  approval?: unknown;
}

interface Feed {
  messages: Message[];
  cursor: number;
}

async function connect(): Promise<Connection | undefined> {
  try {
    const info = JSON.parse(
      readFileSync(join(home, "connection.json"), "utf8"),
    ) as { url?: string; token?: string };
    if (
      !info.url ||
      !info.token ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url)
    )
      return undefined;
    const client = new Client(info.url, info.token);
    await client.get("health");
    return { client, url: info.url };
  } catch {
    return undefined;
  }
}

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    await delay(150);
    const connected = await connect();
    if (connected) return connected;
  }
  return undefined;
}

async function runServerCommand(
  client: Client,
  rl: Interface | null,
  text: string,
): Promise<CommandResult> {
  let result = await client.post<CommandResult>("commands", {
    conversationId: "main",
    text,
  });
  if (result.confirm) {
    if (result.text) console.error(result.text);
    if (!rl) {
      process.exitCode = 4;
      return result;
    }
    const answer = (await rl.question("确认执行？[y/N] ")).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") return result;
    result = await client.post<CommandResult>("commands", {
      conversationId: "main",
      text,
      confirmed: true,
      ...(result.hash !== undefined
        ? { confirmation: { hash: result.hash, revision: result.revision } }
        : {}),
    });
  }
  if (result.text) console.log(result.text);
  if (result.open) console.log(result.open);
  return result;
}

async function waitForReply(
  client: Client,
  receipt: MessageReceipt,
  signal: AbortSignal,
): Promise<MessageThread> {
  const response = await client.events(receipt.eventCursor, signal);
  if (!response.ok || !response.body)
    throw new Error("无法读取回复进度，请查看网页或稍后重试");
  let finished = false;
  for await (const frame of readSse(response.body)) {
    if (frame.event !== "changes") continue;
    const event = JSON.parse(frame.data) as ServerEvent;
    if (event.type === "refresh") {
      const current = await client.get<MessageThread>(
        "messages/" + receipt.messageId,
      );
      if (
        ["done", "failed", "cancelled", "interrupted"].includes(
          current.msg.status,
        )
      ) {
        return current;
      }
      continue;
    }
    if (event.conversationId === "main") {
      if (
        event.type === "approval.created" ||
        event.type === "approval.forwarded"
      ) {
        console.error(
          `\n有操作需要确认，输入 /approve ${event.ref} 查看并处理`,
        );
      }
      if (
        event.ref === receipt.messageId &&
        ["message.done", "message.failed", "message.cancelled", "message.interrupted"].includes(
          event.type,
        )
      ) {
        finished = true;
        break;
      }
      if (
        receipt.runId &&
        event.type === "run.settled" &&
        event.ref === receipt.runId
      ) {
        finished = true;
        break;
      }
    }
  }
  if (!finished && signal.aborted)
    throw new Error("等待回复已取消");
  return client.get<MessageThread>("messages/" + receipt.messageId);
}

function printThread(thread: MessageThread) {
  if (thread.response) console.log(thread.response.text);
  else if (thread.msg.status === "failed")
    throw new Error(thread.run?.error || "回复失败");
  if (thread.run && thread.run.status !== "completed") process.exitCode = 2;
}

async function startService() {
  const proc = spawn(
    process.execPath,
    [fileURLToPath(new URL("../server/index.ts", import.meta.url))],
    { detached: true, stdio: "ignore" },
  );
  proc.unref();
  const connected = await waitForServer();
  if (!connected) {
    console.error("服务启动失败，请运行 suo start -f 查看详情");
    process.exitCode = 3;
    return;
  }
  return connected;
}

async function run() {
  const one = process.argv.slice(2).join(" ").trim();
  if (showHelp(one)) return;
  let connected = await connect();
  if (one === statusCommand) {
    console.log(connected ? `服务运行中 ${connected.url}/` : "服务未运行");
    if (connected) {
      const { tasks } = await connected.client.get<{
        tasks: { title: string; status: string }[];
      }>("maintenance");
      for (const task of tasks) {
        const state = task.status === "queued"
          ? "排队中"
          : task.status === "stopping" ? "正在停止" : "进行中";
        console.log(`${task.title} · ${state}`);
      }
    }
    return;
  }
  if (one === stopLearningCommand) {
    const result = await connected?.client.post<{ stopped: number }>("maintenance/stop", {});
    console.log(
      result?.stopped ? `正在停止 ${result.stopped} 项后台学习` : "后台学习空闲",
    );
    return;
  }
  if (one === stopCommand) {
    if (connected) await connected.client.post("shutdown", {});
    console.log(connected ? "正在停止梭" : "服务已停止");
    return;
  }
  if (one === `${startCommand} -f` || one === `${startCommand} --foreground`) {
    if (connected) {
      console.log(`服务已在运行 ${connected.url}/`);
      return;
    }
    const serverEntry = fileURLToPath(
      new URL("../server/index.ts", import.meta.url),
    );
    const child = spawn(process.execPath, [serverEntry], { stdio: "inherit" });
    await new Promise<void>((resolveDone) => {
      child.once("exit", (code) => {
        if (code) process.exitCode = code;
        resolveDone();
      });
    });
    return;
  }
  if (!connected) connected = await startService();
  if (!connected) return;
  if (one === startCommand) {
    console.log(`梭运行中 ${connected.url}/`);
    return;
  }
  if (one === webCommand) {
    const health = await connected.client.get<{ web?: boolean }>("health");
    if (!health.web)
      throw new Error("Web 尚未构建，请在项目目录运行 npm run build 后重启服务");
    console.log(`${connected.url}/`);
    return;
  }
  const { client } = connected;
  const rl = one
    ? null
    : createInterface({ input: process.stdin, output: process.stderr });
  rl?.setPrompt("> ");
  const listener = new AbortController();
  const cancel = () => {
    void client
      .post("commands", { conversationId: "main", text: "/stop" })
      .catch(() => {});
    if (one) listener.abort();
  };
  if (rl) rl.on("SIGINT", cancel);
  else process.on("SIGINT", cancel);
  if (rl) {
    console.error("梭 · 主对话   /help 查看命令  /exit 退出");
    const page = await client.get<Feed>("conversations/main/messages", {
      limit: 5,
    });
    for (const msg of page.messages.filter((row) => !row.meta.taskReport))
      console.error(
        `${msg.role === "user" ? "你" : "梭"}  ${msg.text.slice(0, 400)}`,
      );
    void followChat(
      client,
      rl,
      page.cursor,
      page.messages.at(-1)?.seq ?? 0,
      listener.signal,
    );
  }
  try {
    do {
      const text = (one || (await rl!.question("> "))).trim();
      if (text === "/exit") break;
      if (!text) continue;
      if (rl && showHelp(text)) continue;
      try {
        const steer = text.match(/^\/steer\s+([\s\S]+)$/);
        if (!steer && text.startsWith("/") && !text.startsWith("//")) {
          await runServerCommand(client, rl, text);
          continue;
        }
        const receipt = await client.post<MessageReceipt>(
          "conversations/main/messages",
          {
            text: steer ? steer[1] : text.replace(/^\/\//, "/"),
            mode: steer ? "steer" : "queue",
            clientMessageId: crypto.randomUUID(),
          },
        );
        if (rl || steer) continue;
        printThread(await waitForReply(client, receipt, listener.signal));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        if (one) process.exitCode = 2;
        else if (error instanceof CliError && error.status === 0)
          process.exitCode = 2;
      }
    } while (!one);
  } finally {
    listener.abort();
    rl?.close();
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 3;
});
