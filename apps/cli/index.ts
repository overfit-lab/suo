#!/usr/bin/env node
import { promptApproval } from "./approval.ts";
import { followChat } from "./events.ts";
import type { Message } from "../../packages/contracts/index.ts";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  showHelp,
  startCommand,
  statusCommand,
  stopCommand,
  webCommand,
} from "./help.ts";

const home = resolve(process.env.SUO_HOME || join(homedir(), ".suo"));
let info: { url: string; token: string };
async function request(path: string, body?: any) {
  const result = await fetch(info.url + "/api/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${info.token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await result.json()) as any;
  if (!result.ok) throw new Error(data.message);
  return data;
}
async function connected() {
  try {
    info = JSON.parse(readFileSync(join(home, "connection.json"), "utf8"));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url)) return false;
    return !!(await request("health")).ok;
  } catch {
    return false;
  }
}
async function run() {
  const one = process.argv.slice(2).join(" ").trim();
  if (showHelp(one)) return;
  const available = await connected();
  if (one === statusCommand) {
    console.log(available ? `服务运行中 ${info.url}/` : "服务未运行");
    return;
  }
  if (one === stopCommand) {
    if (available) await request("shutdown", {});
    console.log(available ? "正在停止梭" : "服务已停止");
    return;
  }
  if (one === `${startCommand} -f` || one === `${startCommand} --foreground`) {
    if (available) {
      console.log(`服务已在运行 ${info.url}/`);
      return;
    }
    const serverEntry = fileURLToPath(
      new URL("../server/index.ts", import.meta.url),
    );
    const child = spawn(process.execPath, [serverEntry], { stdio: "inherit" });
    await new Promise<void>((res) => {
      child.once("exit", (code) => {
        if (code) process.exitCode = code;
        res();
      });
    });
    return;
  }
  if (!available) {
    const proc = spawn(
      process.execPath,
      [fileURLToPath(new URL("../server/index.ts", import.meta.url))],
      { detached: true, stdio: "ignore" },
    );
    proc.unref();
    for (let i = 0; i < 100; i++) {
      await delay(150);
      if (await connected()) break;
    }
    if (!(await connected())) {
      console.error("服务启动失败，请运行 suo start -f 查看详情");
      process.exitCode = 3;
      return;
    }
  }
  if (one === startCommand) {
    console.log(`梭运行中 ${info.url}/`);
    return;
  }
  if (one === webCommand) {
    if (!(await request("health")).web)
      throw new Error("Web 尚未构建，请在项目目录运行 npm run build 后重启服务");
    console.log(`${info.url}/`);
    return;
  }
  const rl = one
    ? null
    : createInterface({ input: process.stdin, output: process.stderr });
  const cancel = () => void request("actions", { op: "stop" }).catch(() => {});
  process.on("SIGINT", cancel);
  rl?.on("SIGINT", cancel);
  const listener = new AbortController();
  if (rl) {
    console.error("梭 · 主对话   /help 查看命令  /exit 退出");
    const { messages, cursor } = await request(
      "conversations/main/messages?limit=5",
    );
    for (const msg of messages.filter((row: Message) => !row.meta.taskReport))
      console.error(
        `${msg.role === "user" ? "你" : "梭"}  ${msg.text.slice(0, 400)}`,
      );
    void followChat(
      info,
      request,
      rl,
      cursor,
      messages.at(-1)?.seq ?? 0,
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
        const approve = text.match(/^\/approve\s+([\w-]+)$/);
        if (rl && approve) {
          const row = await request("approvals/" + approve[1]);
          if (row.status !== "pending") throw new Error("申请已处理");
          const decision = await promptApproval(row, rl);
          if (decision)
            await request(`approvals/${row.id}/decision`, {
              ...decision,
              hash: row.hash,
              expectedRevision: row.revision,
            });
          continue;
        }
        const steer = text.match(/^\/steer\s+([\s\S]+)$/);
        if (!steer && text.startsWith("/") && !text.startsWith("//")) {
          let result = await request("commands", { text });
          if (result.confirm) {
            console.error(result.text);
            if (!rl) {
              process.exitCode = 4;
              return;
            }
            if ((await rl.question("确认执行？[y/N] ")) !== "y") continue;
            result = await request("commands", {
              text,
              confirmed: true,
              confirmation: { hash: result.hash, revision: result.revision },
            });
          }
          console.log(result.text);
          continue;
        }
        const { messageId } = await request("conversations/main/messages", {
          text: steer ? steer[1] : text.replace(/^\/\//, "/"),
          mode: steer ? "steer" : "now",
          clientMessageId: crypto.randomUUID(),
        });
        if (rl || steer) continue;
        let printed = 0;
        const shown = new Set<string>();
        for (;;) {
          const { msg, response, run, approval } = await request(
            "messages/" + messageId,
          );
          if (approval && !shown.has(approval.id)) {
            shown.add(approval.id);
            await promptApproval(approval, null);
          }
          if (response) {
            console.log(response.text.slice(printed));
            if (one && run.status !== "completed") process.exitCode = 2;
            break;
          }
          if (!["queued", "running"].includes(msg.status)) break;
          const { live } = await request("conversations/main/messages?limit=1");
          if (live?.messageId === messageId && live.text.length > printed) {
            process.stdout.write(live.text.slice(printed));
            printed = live.text.length;
          }
          await delay(180);
        }
      } catch (e) {
        console.error((e as Error).message);
        if (one) process.exitCode = 2;
      }
    } while (!one);
  } finally {
    listener.abort();
    rl?.close();
  }
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 3;
});
