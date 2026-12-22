import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fixture, input } from "./fixture.ts";

const instant = Date.parse("2026-12-18T15:38:11.927Z");
const local = "2026-12-18T23:38:11.927+08:00";
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+08:00$/;

function renderInProcess(timezone: string) {
  const urls = [
    new URL("../packages/storage/index.ts", import.meta.url).href,
    new URL("../packages/context/assembly.ts", import.meta.url).href,
    new URL("../packages/runtimes/prompt.ts", import.meta.url).href,
  ];
  const script = `
    import { mkdtempSync, rmSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { Store } from ${JSON.stringify(urls[0])};
    import { clock } from ${JSON.stringify(urls[1])};
    import { historyText, renderTurn } from ${JSON.stringify(urls[2])};
    const instant = ${instant};
    const home = mkdtempSync(join(tmpdir(), "suo-time-"));
    const store = new Store(home);
    const time = clock(store, instant);
    const message = {
      id: "m1",
      seq: 1,
      created: instant,
      role: "user",
      source: "web",
      text: "消息",
    };
    const context = {
      now: time.now,
      timezone: time.timezone,
      source: "web",
      history: [message],
    };
    const output = {
      now: time.now,
      timezone: time.timezone,
      history: historyText(message, time.timezone),
      turn: renderTurn(context, "现在"),
    };
    store.close();
    rmSync(home, { recursive: true, force: true });
    process.stdout.write(JSON.stringify(output));
  `;
  return execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", script],
    { env: { ...process.env, TZ: timezone }, encoding: "utf8" },
  );
}

test("timestamps render byte-identically in UTC and Shanghai processes with an explicit offset", () => {
  const utc = renderInProcess("UTC");
  const shanghai = renderInProcess("Asia/Shanghai");
  assert.equal(utc, shanghai);
  const output = JSON.parse(shanghai);
  assert.equal(output.timezone, "Asia/Shanghai");
  assert.equal(output.now, local);
  assert.doesNotMatch(shanghai, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  assert.equal(
    output.history,
    `【User · ${local}】\n消息`,
  );
  assert.match(
    output.turn,
    new RegExp(
      `【Current time】\\n${local.replaceAll("+", "\\+")} Friday Asia/Shanghai`,
    ),
  );
});

test("the current time block and message headers share the same timestamp", () => {
  const output = JSON.parse(renderInProcess("UTC"));
  const [header] = output.history.split("\n");
  const timeLine = output.turn.split("\n")[1];
  assert.equal(header, `【User · ${local}】`);
  assert.equal(timeLine, `${local} Friday Asia/Shanghai`);
  assert.ok(header.includes(local) && timeLine.startsWith(local));
});

test("task progress entries carry local timestamps and server-derived relative strings", (ctx) => {
  const { core } = fixture(ctx);
  const { s, conversations: chats } = core;
  const task = core.task("main", "整理资料", { goal: "列出目录" });
  const run = s.put("attempt", {
    taskId: task.id,
    chat: "main",
    attempt: 1,
    status: "running",
  });
  s.patch(task.id, { status: "running", runId: run.id, progress: "执行中" });
  const row = chats.send("main", input("查看任务"));
  const context = chats.context(s.msg(row.messageId));
  const entry = context.tasks?.[0];
  assert.ok(entry);
  assert.match(entry.createdAt, timestampPattern);
  assert.match(entry.updatedAt, timestampPattern);
  const ago = /^(just now|\d+ seconds? ago|\d+ minutes? ago|\d+ hours?( \d+ minutes?)? ago|\d+ days?( \d+ hours?)? ago)$/;
  const elapsed = /^Running for \d+ (seconds?|minutes?|hours?( \d+ minutes?)?|days?( \d+ hours?)?)$/;
  assert.match(entry.createdAgo, ago);
  assert.match(entry.updatedAgo, ago);
  assert.ok(entry.runningFor);
  assert.match(entry.runningFor, elapsed);
});
