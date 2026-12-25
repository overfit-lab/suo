import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, input } from "./fixture.ts";
import { setup } from "./server.ts";
import { installAssistant } from "./assistant.ts";
import { defaultProjectId } from "../packages/contracts/project.ts";
import { action } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";

async function project(t: TestContext, core: Suo, title: string) {
  const directory = mkdtempSync(join(tmpdir(), "suo-select-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "AGENTS.md"), `Guidance for ${title}`);
  const skills = join(directory, ".agents/skills/check");
  mkdirSync(skills, { recursive: true });
  writeFileSync(
    join(skills, "SKILL.md"),
    `---\nname: check\ndescription: Review for ${title}\n---\nOnly ${title}`,
  );
  writeFileSync(join(directory, "title.txt"), title);
  return action(core, "main", "project.add", {
    title,
    directory,
    confirmed: true,
  });
}

test("conversations fix their project and workspace mode at creation", async (t) => {
  const { core } = fixture(t);
  const p = await project(t, core, "Documents");
  const isolated = await core.conversations.create({
    projectId: p.id,
    workspaceMode: "isolated",
  });
  assert.equal(isolated.projectId, p.id);
  assert.equal(isolated.workspaceMode, "isolated");
  const copy = core.conversations.workspace(isolated.id);
  assert.notEqual(copy.root, p.directory);
  assert.equal(copy.isolated, true);
  const shared = core.conversations.new({
    projectId: p.id,
    workspaceMode: "shared",
  });
  assert.equal(core.conversations.workspace(shared.id).root, p.directory);
  assert.throws(() =>
    core.conversations.change(isolated.id, { projectId: defaultProjectId }),
  );
  assert.throws(() =>
    core.conversations.change(isolated.id, { workspaceMode: "shared" }),
  );
  assert.throws(() =>
    core.conversations.send(isolated.id, {
      ...input("change"),
      projectId: defaultProjectId,
    }),
  );
  assert.throws(() =>
    core.conversations.send(
      "main",
      { ...input("change"), projectId: p.id },
      "automation",
    ),
  );
});
test("starting a conversation is atomic and retrying the first message returns the same receipt", async (t) => {
  const { core, url } = await setup(t);
  installAssistant(core);
  const post = async (body: object) =>
    fetch(url + "/conversations/start", {
      method: "POST",
      headers: { "X-Suo": "1", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const request = {
    conversation: {
      projectId: defaultProjectId,
      workspaceMode: "isolated",
    },
    ...input("test"),
  };
  const failed = await post({ ...request, agent: { permission: "invalid" } });
  assert.ok(!failed.ok);
  assert.equal(core.s.all("conversation").length, 1);
  const first = await post(request);
  const ack = (await first.json()) as { conversationId: string };
  assert.equal(first.status, 200, JSON.stringify(ack));
  assert.deepEqual(await (await post(request)).json(), ack);
  assert.equal(core.s.all("conversation").length, 2);
  assert.equal(
    core.s.need(ack.conversationId).workspaceMode,
    "isolated",
  );
  assert.equal(
    (await post({ ...request, text: "other" })).status,
    409,
  );
});
