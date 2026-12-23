import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fixture, input } from "./fixture.ts";
import { registry } from "./tools.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";

import { backend, reply, failure, type Payload } from "./chatStream.ts";
const question = "整理资料，保留结论";
const brief = "上次已找到相关资料";
const answer = "已汇总";
const timeCall = { name: "time_get" };

function conversation(ctx: TestContext) {
  const { core, restart } = fixture(ctx);
  core.runtime.setKey("opencode-go", "fixture");
  core.s.patch("main", { backend });
  const requests: Payload[] = [],
    summaries: Payload[] = [];
  const window = core.runtime.piModel(backend).model.contextWindow;
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  const run = async (
    main: (round: number) => Response | Promise<Response>,
    summary: (signal: AbortSignal) => Response | Promise<Response> = () =>
      reply(brief),
  ) => {
    globalThis.fetch = async (url, init) => {
      const request = new Request(url, init);
      const body = (await request.json()) as Payload;
      if (!body.tools?.length) {
        summaries.push(body);
        return summary(request.signal);
      }
      return main(requests.push(body));
    };
    const { messageId } = core.conversations.send("main", input(question));
    await core.turn(core.s.msg(messageId));
    return core.s.messages("main").at(-1)!.text;
  };
  return { core, requests, summaries, run, window, restart };
}

function populate(core: ReturnType<typeof conversation>["core"]) {
  for (let index = 0; index < 18; index++)
    core.s.add(
      "main",
      index % 2 ? "assistant" : "user",
      ("material " + index + " ").repeat(560),
    );
}

test("Pi compacts automatically on its own window and resumes after restart without a second summary", async (ctx) => {
  const { core, run, requests, summaries, window, restart } = conversation(ctx);
  populate(core);
  assert.equal(await run(() => reply(answer, window - 500)), answer);
  assert.equal(await run(() => reply("压缩后")), "压缩后");
  assert.equal(summaries.length, 1);
  assert.match(JSON.stringify(requests.at(-1)), new RegExp(brief));
  const reopened = await restart();
  reopened.runtime.setKey("opencode-go", "fixture");
  const message = reopened.conversations.send("main", input("继续工作"));
  await reopened.turn(reopened.s.msg(message.messageId));
  assert.equal(requests.length, 3);
  assert.equal(summaries.length, 1);
  assert.match(JSON.stringify(requests.at(-1)), new RegExp(brief));
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /material 0 /);
  assert.ok(reopened.s.search("material 0").length);
});

test("failed manual compaction preserves the session and all visible messages", async (ctx) => {
  const { core, run } = conversation(ctx);
  populate(core);
  assert.equal(
    await run(
      () => reply(answer),
      () => failure("summary failed"),
    ),
    answer,
  );
  const before = core.s.messages("main");
  const session = core.s.all("runtimeSession")[0];
  await assert.rejects(action(core, "main", "conversation.compact"));
  assert.equal(core.s.all("compaction")[0].status, "failed");
  assert.deepEqual(core.s.messages("main"), before);
  assert.equal(await run(() => reply(answer)), answer);
  assert.equal(core.s.all("runtimeSession")[0].sessionId, session.sessionId);
});

test("manual compaction operates on the Pi session and keeps journal history", async (ctx) => {
  const { core, run, requests, summaries } = conversation(ctx);
  populate(core);
  assert.equal(await run(() => reply(answer)), answer);
  const before = core.s.messages("main");
  const session = core.s.all("runtimeSession")[0];
  await action(core, "main", "conversation.compact");
  assert.equal(core.s.all("compaction")[0].status, "completed");
  assert.deepEqual(core.s.messages("main"), before);
  assert.equal(summaries.length, 1);
  assert.equal(await run(() => reply(answer)), answer);
  assert.equal(core.s.all("runtimeSession")[0].sessionId, session.sessionId);
  assert.match(JSON.stringify(requests.at(-1)), new RegExp(brief));
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /material 0 /);
});

test("a short window failure preserves completed side effects and avoids blind host retries", async (ctx) => {
  const { core, run, requests } = conversation(ctx);
  const result = await run((round) =>
    round === 1
      ? reply([
          {
            name: "artifact_create",
            args: { title: "report.txt", content: "正文" },
          },
        ])
      : failure(),
  );
  assert.match(result, /context length/);
  assert.equal(requests.length, 2);
  assert.equal(core.s.all("file").length, 1);
  assert.equal(core.s.all("run")[0].delivery, "accepted");
  assert.equal(core.s.all("run")[0].status, "failed");
});

test("ordinary provider errors pass through on the first attempt", async (ctx) => {
  const { run, requests, summaries } = conversation(ctx);
  assert.match(await run(() => failure("invalid account")), /invalid account/);
  assert.equal(requests.length, 1);
  assert.equal(summaries.length, 0);
});

test("transient upstream errors retry through Pi and succeed", async (ctx) => {
  const { run, requests } = conversation(ctx);
  let calls = 0;
  const result = await run(() =>
    ++calls === 1
      ? failure(
          "Upstream request failed: [400001] The request is invalid: the request was rejected by an internal MaaS component.",
        )
      : reply(answer),
  );
  assert.equal(result, answer);
  assert.equal(requests.length, 2);
});

test("consecutive tool calls are recorded without saving arguments, blocking execution, or crossing run boundaries", async (ctx) => {
  const { core } = fixture(ctx);
  const args = { query: "sensitive-input-8372" };
  const tools = () =>
    registry(core, "main", uid(), new AbortController().signal);
  const first = tools(),
    second = tools();
  for (const scope of [first, first, second, first])
    await scope.history_search.call(args);
  const operations = core.s.all("operation");
  assert.equal(operations.length, 4);
  assert.ok(operations.every((op) => op.status === "completed"));
  assert.equal(operations.filter((op) => op.repeated === 3).length, 1);
  assert.doesNotMatch(
    JSON.stringify(core.s.all("operation")),
    /sensitive-input/,
  );
  await first.history_search.call(args);
  await first.history_search.call({ query: "another" });
  await first.history_search.call(args);
  assert.equal(core.s.all("operation").filter((op) => op.repeated).length, 1);
});

test("a withdrawn message invalidates the native session and stays out of replay", async (ctx) => {
  const { core, run, requests } = conversation(ctx);
  const old = core.s.add("main", "user", "第一条重要决策");
  core.s.add("main", "assistant", "最近回复");
  await run(() => reply(answer));
  assert.match(JSON.stringify(requests[0]), /第一条重要决策/);
  core.s.updateMessage(old.id, "done", { suppressed: true });
  await run(() => reply(answer));
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /第一条重要决策/);
  assert.match(JSON.stringify(requests.at(-1)), /最近回复/);
});

test("repeated unhandled events are marked per chat without changing delivery or routing", async (ctx) => {
  const { core } = fixture(ctx);
  const second = core.conversations.new({});
  const event = {
    kind: "document.pending",
    source: "import",
    title: "文件待核对",
  };
  const same = { ...event, id: uid() };
  await core.fire("main", same);
  await core.fire("main", same);
  await core.fire(second.id, event);
  await core.fire("main", event);
  const decisions = () => core.s.decisions("main", event.kind, "event");
  assert.equal(decisions().length, 2);
  assert.ok(decisions().every((d) => !d.repeated));
  await core.fire("main", event);
  assert.equal(decisions().at(-1)?.repeated, 3);
  assert.equal(core.s.messages("main").length, 0);
  core.tree.save("main", "通知我", {
    on: event.kind,
    root: { type: "remind", template: "已接手" },
  });
  await core.fire("main", event);
  assert.equal(core.s.all("inbox")[0].body, "已接手");
});

test("a delegated task keeps its goal, checkpoint and generated file across tool steps", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.setKey("opencode-go", "fixture");
  const task = core.task("main", "编制报告", { auto: true, backend });
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  const requests: Payload[] = [];
  globalThis.fetch = async (url, init) => {
    const body = (await new Request(url, init).json()) as Payload;
    if (!body.tools?.length) return reply(brief);
    switch (requests.push(body)) {
      case 1:
        return reply([
          {
            name: "artifact_create",
            args: { title: "已核实.txt", content: "检查通过" },
          },
        ]);
      case 2:
        return reply([timeCall]);
      case 3:
        return reply([
          {
            name: "result_submit",
            args: { files: [core.s.all("file")[0].id], summary: answer },
          },
        ]);
      default:
        return reply(answer);
    }
  };
  await core.background(
    core.s.patch(task.id, { checkpoint: { next: "写入已核实的结果" } }),
  );
  const final = core.s.need(task.id);
  assert.equal(final.status, "completed");
  assert.equal(final.result, answer);
  assert.equal(core.s.all("file").length, 1);
  assert.equal(final.artifacts.length, 1);
  const resumed = JSON.stringify(requests[2].messages);
  assert.match(resumed, /编制报告/);
  assert.match(resumed, /写入已核实的结果/);
  assert.ok(resumed.includes(final.artifacts[0]));
  assert.equal(core.s.all("usage")[0].lane, "background");
});
