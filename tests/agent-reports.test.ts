import { test } from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { fixture, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";
import { chatTimeline } from "../apps/web/src/chat/chatTimeline.ts";

for (const lane of ["background", "chat"]) {
  test(
    `Pi ${lane} collects a late review, follows up on its call limit and delivers one answer`,
    { timeout: 20000 },
    async (t) => {
      const { core } = fixture(t);
      await action(core, "main", "config", {
        values: { delegationDepth: "1" },
      });
      core.runtime.setKey("opencode-go", "fixture");
      core.s.patch("main", { backend });
      const original = globalThis.fetch;
      t.after(() => {
        globalThis.fetch = original;
      });
      const parent: Payload[] = [];
      const reviewer: Payload[] = [];
      const release = Promise.withResolvers<void>();
      const run = core.runtime.run.bind(core.runtime);
      core.runtime.run = async (request) => {
        const text = await run(request);
        if (text === "正在等待审查结果") release.resolve();
        return text;
      };
      globalThis.fetch = async (url, init) => {
        const request = (await new Request(url, init).json()) as Payload;
        if (!request.tools?.some((tool) => tool.function.name === "delegate")) {
          reviewer.push(request);
          await release.promise;
          if (reviewer.length === 1) {
            const child = core.s
              .all("run")
              .find((run) => run.role === "subagent")!;
            core.s.patch(child.id, { budget: { calls: 1 } });
            return reply([
              {
                name: "progress_report",
                args: { progress: "查到了边界条件" },
              },
            ]);
          }
          return reply("空数组会越界");
        }
        parent.push(request);
        switch (parent.length) {
          case 1:
            return reply([
              {
                name: "review",
                args: {
                  code: "return a[0]",
                  purpose: "读取首项",
                  workspace: "shared",
                },
              },
            ]);
          case 2: {
            return reply("正在等待审查结果");
          }
          case 3: {
            const id = core.s
              .all("run")
              .find((run) => run.role === "subagent")?.id;
            return reply([
              { name: "send_agent", args: { agent: id, text: "请给结论" } },
              { name: "wait_agents", args: { ids: id } },
            ]);
          }
          default:
            return reply("审查结论是空数组会越界");
        }
      };
      const goal = "核对读取首项的代码";
      let response;
      let expected: string[] = [];
      if (lane === "background") {
        const task = core.task("main", goal, {
          auto: true,
          access: { workspace: "read" },
        });
        await core.background(task);
        expected = [task.id];
        response = core.s.need(task.id).result;
      } else {
        const { messageId } = core.conversations.send("main", input(goal));
        await core.turn(core.s.msg(messageId));
        const messages = core.s.messages("main");
        response = messages.at(-1)?.text;
        assert.deepEqual(
          chatTimeline(messages).map((row) => row.text),
          [goal, "正在等待审查结果", "审查结论是空数组会越界"],
        );
      }
      assert.equal(
        response,
        "审查结论是空数组会越界",
        JSON.stringify(
          core.s.all("task").map(({ status, error }) => ({ status, error })),
        ),
      );
      assert.equal(parent.length, 4);
      assert.equal(reviewer.length, 2);
      assert.match(JSON.stringify(parent[2].messages), /budget_exhausted/);
      assert.match(JSON.stringify(parent[2].messages), /核对读取首项的代码/);
      assert.match(JSON.stringify(reviewer[1].messages), /查到了边界条件/);
      assert.match(JSON.stringify(parent[3].messages), /空数组会越界/);
      await core.poll();
      assert.deepEqual(
        core.s
          .queue()
          .flatMap(
            (m) => m.meta.taskReport?.map(({ id }: { id: string }) => id) ?? [],
          ),
        expected,
      );
      assert.deepEqual(
        core.s.all("inbox").map((row) => row.task),
        expected,
      );
    },
  );
}
