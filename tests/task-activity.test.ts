import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { registry } from "../packages/tools/index.ts";
import { activityFor, taskActivity } from "../packages/core/activity.ts";

for (const relation of ["worker", "sub", "new"])
  test(
    relation +
      " exposes live activity to the owner and only reported progress to the parent",
    async (ctx) => {
      const { core, restart } = fixture(ctx);
      const { s } = core;
      const file = core.chats.file(
        "main",
        "source.txt",
        Buffer.from("private content"),
      );
      const task = core.task("main", "核对", {
        auto: true,
        relation,
        files: [file.id],
        notify: "none",
      });
      const tools = registry(
        core,
        "main",
        "observer",
        AbortSignal.timeout(10000),
      );
      core.runtime.run = async (request) => {
        await request.tools.artifact_get.call({ id: file.id });
        request.progress?.({
          sessionUpdate: "tool_call",
          toolCallId: "native",
          kind: "read",
          title: "read",
          status: "in_progress",
          locations: [{ path: "private/live.ts" }],
        });
        const target = s.need(task.id).targetChat;
        const live = taskActivity(s, task.id)[0].activity!;
        assert.deepEqual(
          live.steps.map((step) => step.status),
          ["completed", "running"],
        );
        assert.equal(live.steps[1].subject, "live.ts");
        assert.doesNotMatch(JSON.stringify(live), /private/);
        assert.deepEqual(
          [...activityFor(s, target, s.messages(target)).values()],
          [live],
        );
        for (const query of [tools.agent_status, tools.task_get]) {
          const status = await query.call({ id: task.id });
          assert.equal(status.status, "running");
          assert.doesNotMatch(
            JSON.stringify(status),
            /live.ts|artifact_get|steps|activity/,
          );
        }
        request.progress?.({
          sessionUpdate: "tool_call_update",
          toolCallId: "native",
          status: "completed",
        });
        await request.tools.result_submit.call({ summary: "已核对" });
        return "完成";
      };
      await core.background(task);
      const done = s.need(task.id);
      assert.equal(done.status, "completed", done.error);
      assert.equal(!!s.need(done.targetChat).archived, relation === "worker");
      const next = await restart();
      const saved = taskActivity(next.s, task.id)[0].activity!;
      assert.equal(saved.steps[1].status, "completed");
      assert.deepEqual(
        [
          ...activityFor(
            next.s,
            done.targetChat,
            next.s.messages(done.targetChat),
          ).values(),
        ],
        [saved],
      );
    },
  );
