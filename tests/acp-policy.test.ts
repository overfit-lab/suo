import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, input } from "./fixture.ts";
import { registry } from "../packages/tools/index.ts";
import { turnWorkspace } from "../packages/tools/guidance.ts";
import { uid } from "../packages/storage/index.ts";

function put(root: string, rel: string, text: string) {
  const target = join(root, rel);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, text);
}

test("local ACP omits duplicate basic file/shell tools and workspace AGENTS.md while keeping Meta-Harness tools and skill paths", async (t) => {
  const { core, home } = fixture(t);
  const ws = join(home, "workspace");
  put(home, "AGENTS.md", "suo global rule");
  put(ws, "AGENTS.md", "workspace rule");
  put(
    join(home, "skills/demo"),
    "SKILL.md",
    "---\nname: demo\ndescription: global demo skill\n---\nDEMO BODY",
  );

  // Local ACP backend
  const acpTools = registry(core, "main", uid(), t.signal, {
    backend: "codex",
  });
  for (const name of [
    "read",
    "write",
    "edit",
    "ls",
    "find",
    "grep",
    "bash",
    "process",
    "workspace_guide",
    "workspace_skill",
    "delegate",
    "review",
    "wait_agents",
    "send_agent",
    "cancel_agent",
  ]) {
    assert.equal(acpTools[name], undefined, `local ACP should not expose ${name}`);
  }
  assert.ok(acpTools.task_create, "local ACP keeps task_create");
  assert.ok(acpTools.memory_search, "local ACP keeps Meta-Harness tools");
  assert.ok(acpTools.tree_get, "local ACP keeps behavior tree tools");

  const acpCtx = await turnWorkspace(core.s, acpTools, t.signal);
  assert.match(acpCtx.userInstructions ?? "", /suo global rule/);
  assert.equal(acpCtx.workspace?.guide, undefined);
  assert.match(
    acpCtx.workspace?.skills ?? "",
    new RegExp(`demo \\(${join(home, "skills/demo/SKILL.md").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\): global demo skill`),
  );

  // Pi backend gets file/shell tools and workspace AGENTS.md, and can read SKILL.md directly via read()
  const piTools = registry(core, "main", uid(), t.signal, {
    backend: "pi/openai/gpt-5",
  });
  assert.ok(piTools.read);
  assert.ok(piTools.write);
  assert.ok(piTools.bash);
  assert.equal(piTools.workspace_guide, undefined);
  assert.equal(piTools.workspace_skill, undefined);

  const piCtx = await turnWorkspace(core.s, piTools, t.signal);
  assert.match(piCtx.workspace?.guide ?? "", /workspace rule/);
  assert.match(piCtx.workspace?.skills ?? "", /demo \(.*SKILL\.md\): global demo skill/);
  const skillDoc = await piTools.read.call({
    path: join(home, "skills/demo/SKILL.md"),
  });
  assert.match(skillDoc.text, /DEMO BODY/);
});

test("ACP permission callback respects chat permission mode and toolCall.kind", async (t) => {
  const { core } = fixture(t);
  const results: Record<string, boolean> = {};

  async function probeMode(permission: "plan" | "ask" | "auto" | "full") {
    core.chats.change("main", { permission });
    core.runtime.run = async (req) => {
      results[`${permission}:read`] = await req.permission({
        title: "Read file",
        kind: "read",
      });
      results[`${permission}:edit`] = await req.permission({
        title: "Edit file",
        kind: "edit",
      });
      results[`${permission}:exec_safe`] = await req.permission({
        title: "Run ls",
        kind: "execute",
        rawInput: { command: "ls -la" },
      });
      if (permission === "full" || permission === "plan") {
        results[`${permission}:delete`] = await req.permission({
          title: "Delete file",
          kind: "delete",
        });
      }
      return "ok";
    };
    const { messageId } = core.chats.send("main", input(`check ${permission}`));
    await core.turn(core.s.msg(messageId));
  }

  await probeMode("plan");
  assert.equal(results["plan:read"], true);
  assert.equal(results["plan:edit"], false);
  assert.equal(results["plan:exec_safe"], false);
  assert.equal(results["plan:delete"], false);

  await probeMode("auto");
  assert.equal(results["auto:read"], true);
  assert.equal(results["auto:edit"], true);
  assert.equal(results["auto:exec_safe"], true);

  await probeMode("full");
  assert.equal(results["full:read"], true);
  assert.equal(results["full:edit"], true);
  assert.equal(results["full:exec_safe"], true);
  assert.equal(results["full:delete"], true);

  // In auto mode, delete triggers a pending approval instead of auto-approving
  core.chats.change("main", { permission: "auto" });
  core.runtime.run = async (req) => {
    const p = req.permission({ title: "Delete file", kind: "delete" });
    const [approval] = core.s.byStatus("approval", "pending");
    assert.ok(approval, "delete in auto mode should request approval");
    await core.decide(approval.id, true, approval.hash, approval.revision);
    assert.equal(await p, true);
    return "approved";
  };
  const { messageId } = core.chats.send("main", input("delete check"));
  await core.turn(core.s.msg(messageId));
});
