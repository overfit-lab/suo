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
  const { core } = fixture(ctx);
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
  return { core, requests, summaries, run, window };
}

test("a background summary covers only earlier work, keeps late instructions and paired results, and uses the selected model without tools", async (ctx) => {
  const { core, run, requests, summaries, window } = conversation(ctx);
  const waiting = Promise.withResolvers<Response>();
  const result = await run(
    (round) => {
      if (round === 1)
        return reply([
          { name: "tool_search", args: { query: "schedule_create" } },
        ]);
      if (round === 2) return reply([timeCall], Math.floor(window * 0.6));
      if (round === 3) {
        core.submit(
          "main",
          { ...input("追加要求，给出表格"), mode: "steer" },
          "web",
        );
        waiting.resolve(reply(brief));
        return reply([timeCall, timeCall], Math.floor(window * 0.81));
      }
      return reply(answer);
    },
    () => waiting.promise,
  );
  assert.equal(result, answer);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].model, requests[0].model);
  assert.match(JSON.stringify(summaries[0].messages), /schedule_create/);
  assert.doesNotMatch(JSON.stringify(requests[2].messages), new RegExp(brief));
  const last = requests.at(-1)!;
  for (const expected of [question, brief, "追加要求，给出表格"])
    assert.ok(JSON.stringify(last.messages).includes(expected));
  assert.ok(last.tools?.some((t) => t.function.name === "schedule_create"));
  const calls = last.messages.flatMap(
    (m) => m.tool_calls?.map((c) => c.id) ?? [],
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(
    last.messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id),
    calls,
  );
  assert.equal(core.s.all("operation").length, 4);
  const [usage] = core.s.all("usage");
  assert.equal(usage.summaryRequests, 1);
  assert.equal(usage.requests, 5);
  assert.equal(usage.output, 50);
  assert.equal(usage.compactions, 1);
  assert.equal(usage.recoveries, 0);
});

test("an overflow continues after an existing file write and preserves the receipt without executing the action again", async (ctx) => {
  const { run, core, requests } = conversation(ctx);
  const result = await run((round) => {
    if (round === 1) return reply([timeCall]);
    if (round === 2)
      return reply([
        {
          name: "artifact_create",
          args: { title: "report.txt", content: "正文" },
        },
      ]);
    if (round === 3) return failure();
    return reply(answer);
  });
  assert.equal(result, answer);
  assert.equal(requests.length, 4);
  const files = core.s.all("file");
  assert.equal(files.length, 1);
  assert.ok(JSON.stringify(requests[3].messages).includes(files[0].id));
  assert.equal(core.s.all("operation").length, 2);
  assert.equal(core.s.all("usage")[0].recoveries, 1);
  assert.equal(core.s.all("run")[0].status, "completed");
});

test("the retry allowance applies to overflows only, and a persistent overflow gives an actionable result", async (ctx) => {
  const { run, requests, core } = conversation(ctx);
  const result = await run(() => failure());
  assert.equal(requests.length, 3);
  assert.match(result, /smaller parts/);
  assert.equal(core.s.all("usage")[0].recoveries, 2);
  assert.ok(
    requests.every((r) => JSON.stringify(r.messages).includes(question)),
  );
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

test(
  "stopping during a summary aborts it and skips the next model call",
  { timeout: 15000 },
  async (ctx) => {
    const { run, requests, core, window } = conversation(ctx);
    let cancelled = false;
    const result = await run(
      (round) =>
        reply([timeCall], round === 2 ? Math.floor(window * 0.81) : 100),
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled = true;
              reject(signal.reason);
            },
            { once: true },
          );
          void action(core, "main", "stop", {});
        }),
    );
    assert.equal(cancelled, true);
    assert.equal(requests.length, 2);
    assert.match(result, /停止/);
  },
);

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

test("a long conversation reuses the history summary and excludes withdrawn messages", async (ctx) => {
  const { core, requests, run, summaries } = conversation(ctx);
  const custom = core.runtime.save({
    key: "fixture",
    definition: {
      name: "短窗口测试",
      baseUrl: "https://example.invalid/v1",
      api: "openai-completions",
      models: ["small"],
      contextWindow: 32_000,
    },
  });
  core.s.patch("main", { backend: `pi/${custom.id}/small` });
  const { s } = core;
  const old = s.add("main", "user", "第一条重要决策");
  for (let i = 0; i < 28; i++)
    s.add("main", "assistant", "梭".repeat(920) + `尾部${i}`);
  s.add("main", "user", "最后一条必须原样保留");
  assert.equal(await run(() => reply(answer)), answer);
  const firstBatch = summaries.length;
  assert.ok(firstBatch > 0);
  const material = JSON.stringify(summaries);
  assert.match(material, /第一条重要决策/);
  assert.doesNotMatch(material, /最后一条必须原样保留/);
  assert.equal(await run(() => reply(answer)), answer);
  assert.equal(summaries.length, firstBatch);
  for (const request of requests) {
    const text = JSON.stringify(request.messages);
    assert.ok(text.includes(brief));
    assert.match(text, /最后一条必须原样保留/);
    assert.match(text, /尾部27/);
  }
  assert.equal(s.msg(old.id).text, "第一条重要决策");
  s.updateMessage(old.id, "done", { suppressed: true });
  assert.equal(
    await run(
      () => reply(answer),
      () => reply("重新整理的摘要"),
    ),
    answer,
  );
  const updated = JSON.stringify([
    requests.at(-1),
    summaries.slice(firstBatch),
  ]);
  assert.doesNotMatch(updated, /第一条重要决策|上次已找到相关资料/);
});

test("summary failures preserve the original request and allow the main task to finish", async (ctx) => {
  const { run, requests, summaries, window, core } = conversation(ctx);
  const result = await run(
    (round) =>
      round <= 2
        ? reply([timeCall], round === 2 ? Math.floor(window * 0.84) : 100)
        : reply(answer),
    () => failure("Unable to summarize"),
  );
  assert.equal(result, answer);
  assert.equal(summaries.length, 1);
  assert.equal(requests.length, 3);
  assert.ok(JSON.stringify(requests.at(-1)?.messages).includes(question));
  assert.equal(core.s.all("usage")[0].requests, 4);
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

test("a delegated task keeps its goal, checkpoint and generated file through recovery", async (ctx) => {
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
        return failure();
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

test("summary usage counts toward an explicit quota before further tool work", async (ctx) => {
  const { core, run, requests, summaries, window } = conversation(ctx);
  await action(core, "main", "config", { values: { tokens: "60" } });
  const result = await run((round) =>
    round <= 2
      ? reply([timeCall], round === 2 ? Math.floor(window * 0.81) : 100)
      : reply(answer),
  );
  assert.match(result, /每轮词元上限.*60/);
  assert.equal(summaries.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(core.s.all("operation").length, 2);
});
