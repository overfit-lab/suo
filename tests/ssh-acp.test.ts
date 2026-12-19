import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import {
  currentWorkspace,
  workspaceContext,
} from "../packages/permissions/projects.ts";
import { setup } from "./server.ts";
import { bindRemote, fakeSsh } from "./sshFixture.ts";

test("ACP bound to an SSH project uses a temp cwd, bridge tools and no native file tools", async (t) => {
  fakeSsh(t);
  const folder = mkdtempSync(join(tmpdir(), "suo-acp-remote-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "remote.txt"), "remote");
  const { core, url } = await setup(t);
  const { projectChat } = await bindRemote(core, {
    target: "acp.example",
    port: 2222,
    user: "dev",
    folder,
  });
  assert.ok(url);

  core.runtime.adapters.claude = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--tools",
  ];
  const runOnce = async (backend: string) => {
    const runId = uid();
    const signal = AbortSignal.timeout(20000);
    const tools = registry(core, projectChat, runId, signal);
    return core.runtime.run({
      runId,
      input: "test",
      backend,
      context: {
        workspace: workspaceContext(core.s, currentWorkspace(core.s, projectChat)),
      },
      tools,
      signal,
      delta: () => {},
      permission: async () => false,
    });
  };
  const listed = JSON.parse(await runOnce("claude"));
  assert.ok(listed.names.includes("suo_read"));
  assert.ok(listed.names.includes("suo_write"));
  assert.ok(listed.names.includes("suo_bash"));
  for (const native of ["Bash", "Edit", "Write"]) {
    assert.ok(listed.disabledTools.includes(native));
  }
  assert.notEqual(listed.cwd, folder);
  assert.ok(!listed.cwd.startsWith(folder + "/"));

  core.runtime.adapters.claude = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--prompt",
    "--system",
  ];
  const prompted = JSON.parse(await runOnce("claude"));
  const system = JSON.stringify(prompted.systemPrompt);
  assert.match(system, /remote SSH host/);
  assert.match(system, /workspace tools/);
  assert.match(system, /suo_read/);
  const prompt = JSON.stringify(prompted.prompt);
  assert.match(prompt, /Current workspace/);
  assert.match(prompt, /dev@acp\.example:/);
});
