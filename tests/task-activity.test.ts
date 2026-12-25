import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";
import { activityFor, taskActivity } from "../packages/conversations/activity.ts";

test("worker activity exposes live steps to the owner while the task view stays private", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const { s } = core;
  const file = core.conversations.file(
    "main",
    "source.txt",
    Buffer.from("private content"),
  );
  const task = core.task("main", "核对", {
    auto: true,
    files: [file.id],
    notify: "none",
  });
  const tools = registry(core, "main", "observer", AbortSignal.timeout(10000));
  let liveId = "";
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
    const live = taskActivity(s, task.id)[0].activity!;
    liveId = taskActivity(s, task.id)[0].id;
    assert.deepEqual(
      live.steps.map((step) => step.status),
      ["completed", "running"],
    );
    assert.equal(live.steps[1].subject, "live.ts");
    assert.doesNotMatch(JSON.stringify(live), /private/);
    assert.deepEqual(
      [...activityFor(s, task.conversationId, []).values()],
      [],
    );
    const status = await tools.task_get.call({ id: task.id });
    assert.equal(status.status, "running");
    assert.doesNotMatch(
      JSON.stringify(status),
      /live.ts|artifact_get|steps|activity/,
    );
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
  const next = await restart();
  const saved = taskActivity(next.s, task.id)[0].activity!;
  assert.equal(taskActivity(next.s, task.id)[0].id, liveId);
  assert.equal(saved.steps[1].status, "completed");
});
