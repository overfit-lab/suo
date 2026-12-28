import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { action } from "../packages/core/commands.ts";
import { primaryRunContext } from "../packages/tasks/context.ts";
import { parseCommandReview } from "../packages/policy/commandReview.ts";
import { preferenceError } from "../packages/contracts/settings.ts";
import type { RunContext } from "../packages/contracts/run.ts";
import { fixture } from "./fixture.ts";

async function makeShellRun(
  t: TestContext,
  core: ReturnType<typeof fixture>["core"],
  mode: "ask" | "auto" = "ask",
): Promise<RunContext> {
  const directory = mkdtempSync(join(tmpdir(), "suo-cmd-review-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const { id: projectId } = await action(core, "main", "project.add", {
    title: "测试项目",
  });
  await action(core, "main", "project.bind", {
    id: projectId,
    confirmed: true,
    directory,
  });
  const conv = core.conversations.new({ projectId });
  return primaryRunContext(core, conv.id, { runId: "run_test", mode });
}

test("parseCommandReview parses allow/ask JSON and fails safe on invalid output", () => {
  assert.deepEqual(
    parseCommandReview('{"verdict":"allow","reason":"常规测试命令"}'),
    { verdict: "allow", reason: "常规测试命令" },
  );
  assert.deepEqual(
    parseCommandReview('```json\n{"verdict":"ask","reason":"会删除文件"}\n```'),
    { verdict: "ask", reason: "会删除文件" },
  );
  assert.deepEqual(parseCommandReview("not json at all"), { verdict: "ask" });
  assert.deepEqual(parseCommandReview('{"verdict":"unknown"}'), { verdict: "ask" });
  assert.deepEqual(parseCommandReview(""), { verdict: "ask" });
});

test("agent.utilityReview accepts only on/off", () => {
  assert.equal(preferenceError("agent.utilityReview", "on"), null);
  assert.equal(preferenceError("agent.utilityReview", "off"), null);
  assert.ok(preferenceError("agent.utilityReview", "maybe"));
});

test("checkAction auto-approves shell command when utility pre-review returns allow", async (t) => {
  const { core } = fixture(t);
  core.s.patch("preferences", {
    values: {
      ...core.s.prefs(),
      "agent.utility": "pi/openai/gpt-4o-mini",
      "agent.utilityReview": "on",
    },
  });
  let reviewed = 0;
  core.runtime.completeUtility = async (req) => {
    reviewed++;
    assert.equal(req.backend, "pi/openai/gpt-4o-mini");
    assert.match(req.input, /npm test/);
    return JSON.stringify({ verdict: "allow", reason: "工作区内测试命令" });
  };

  const run = await makeShellRun(t, core, "ask");
  const controller = new AbortController();
  const grant = await core.checkAction(
    run,
    "bash",
    { args: { command: "npm test" } },
    controller.signal,
    { shell: true },
  );

  assert.equal(reviewed, 1);
  assert.equal(grant.effect, "change");
  assert.equal(core.s.all("approval").length, 0);
});

test("checkAction escalates to owner with reviewReason when utility pre-review returns ask", async (t) => {
  const { core } = fixture(t);
  core.s.patch("preferences", {
    values: {
      ...core.s.prefs(),
      "agent.utility": "pi/openai/gpt-4o-mini",
      "agent.utilityReview": "on",
    },
  });
  core.runtime.completeUtility = async () =>
    JSON.stringify({ verdict: "ask", reason: "会删除目录中的文件" });

  const run = await makeShellRun(t, core, "auto");
  const controller = new AbortController();
  const pending = core.checkAction(
    run,
    "bash",
    { args: { command: "rm -rf src" } },
    controller.signal,
    { shell: true },
  );

  // Wait for the approval record to be created.
  for (let i = 0; i < 50 && core.s.all("approval").length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const approvals = core.s.all("approval");
  assert.equal(approvals.length, 1);
  assert.equal(
    (approvals[0].details as Record<string, unknown>).reviewReason,
    "会删除目录中的文件",
  );

  // Deny so the promise settles cleanly.
  await core.decide(approvals[0].id, false, approvals[0].hash, approvals[0].revision);
  await assert.rejects(() => pending, /not authorized/i);
});

test("checkAction never bypasses owner approval for credentials or irreversible effects", async (t) => {
  const { core } = fixture(t);
  core.s.patch("preferences", {
    values: {
      ...core.s.prefs(),
      "agent.utility": "pi/openai/gpt-4o-mini",
      "agent.utilityReview": "on",
    },
  });
  let called = false;
  core.runtime.completeUtility = async () => {
    called = true;
    return JSON.stringify({ verdict: "allow", reason: "should not be called" });
  };

  const run = await makeShellRun(t, core, "auto");
  const controller = new AbortController();
  const pending = core.checkAction(
    run,
    "bash",
    { args: { command: "cat ~/.ssh/id_rsa" } },
    controller.signal,
    { shell: true },
  );

  for (let i = 0; i < 50 && core.s.all("approval").length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(called, false);
  const approvals = core.s.all("approval");
  assert.equal(approvals.length, 1);

  await core.decide(approvals[0].id, false, approvals[0].hash, approvals[0].revision);
  await assert.rejects(() => pending, /not authorized/i);
});
