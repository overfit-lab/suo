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
test("concurrent main messages keep separate projects, instructions, skills, memory and file tools", async (t) => {
  const { core } = fixture(t);
  const projects = await Promise.all(
    ["north", "south"].map((title) => project(t, core, title)),
  );
  for (const p of projects)
    core.memory.add(core.chats.new({ work_in: p.id }).id, {
      scope: "project",
      key: "review",
      title: `Remember ${p.title}`,
    });
  const calls = new Map<string, any>();
  const gate = Promise.withResolvers<void>();
  const pending = new Map<string, () => Promise<void>>();
  core.runtime.run = async ({ context, tools, input }) => {
    pending.set(input, async () => {
      calls.set(input, {
        context,
        title: (await tools.read.call({ path: "title.txt" })).text,
        skill: (await tools.workspace_skill.call({ name: "check" })).text,
        projects: await tools.project_list.call({}),
      });
    });
    if (pending.size === 2)
      Promise.all([...pending.values()].map((call) => call())).then(
        () => gate.resolve(),
        gate.reject,
      );
    await gate.promise;
    return "ready";
  };
  const messages = projects.map((p) =>
    core.s.msg(
      core.chats.send("main", { ...input(p.title), projectId: p.id }).messageId,
    ),
  );
  await Promise.all(messages.map((m) => core.turn(m)));
  assert.equal(
    calls.size,
    2,
    JSON.stringify(core.s.messages("main").map((m) => m.text)),
  );
  for (const p of projects) {
    const { context, title, skill, projects: visible } = calls.get(p.title);
    assert.equal(context.workspace.directory, p.directory);
    assert.match(
      context.workspace.guide,
      new RegExp("Guidance for " + p.title),
    );
    assert.match(context.workspace.guide, new RegExp("Review for " + p.title));
    assert.match(
      JSON.stringify(context.memory),
      new RegExp("Remember " + p.title),
    );
    assert.doesNotMatch(
      JSON.stringify(context.memory),
      new RegExp(
        "Remember " + projects.find((other) => other.id !== p.id)!.title,
      ),
    );
    assert.equal(title, p.title);
    assert.match(skill, new RegExp("Only " + p.title));
    assert.equal(visible.find((r: { current: boolean }) => r.current).id, p.id);
  }
  assert.equal(core.s.need("main").projectId, defaultProjectId);
});
test("empty chats allow choosing a project and copy until the first turn, and stale choices are rejected", async (t) => {
  const { core } = fixture(t);
  const p = await project(t, core, "Documents");
  const empty = core.chats.new({});
  const selection = { projectId: p.id, workspace: "new" };
  const chat = core.chats.chooseProject(empty.id, selection);
  assert.notEqual(chat.copy.directory, p.directory);
  assert.throws(() =>
    core.chats.chooseProject(empty.id, {
      ...selection,
      workspace: "share",
      expectedRevision: empty.revision,
    }),
  );
  core.chats.chooseProject(chat.id, {
    projectId: defaultProjectId,
    workspace: "share",
  });
  assert.equal(core.s.need(chat.id).copy, undefined);
  assert.equal(
    core.chats.chooseProject(chat.id, selection).copy.directory,
    chat.copy.directory,
  );
  core.chats.send(chat.id, input("start"));
  assert.throws(() =>
    core.chats.chooseProject(chat.id, {
      projectId: defaultProjectId,
      workspace: "share",
    }),
  );
  assert.throws(() => core.chats.chooseProject("main", selection));
  assert.throws(() =>
    core.chats.send(chat.id, {
      ...input("change"),
      projectId: defaultProjectId,
    }),
  );
  assert.throws(() =>
    core.chats.send(
      "main",
      { ...input("change"), projectId: p.id },
      "automation",
    ),
  );
});
test("a queued main message cannot follow a rebound project to a new directory", async (t) => {
  const { core } = fixture(t);
  const p = await project(t, core, "work");
  const { messageId } = core.chats.send("main", {
    ...input("read"),
    projectId: p.id,
  });
  await action(core, "main", "project.unbind", { id: p.id });
  await action(core, "main", "project.bind", {
    id: p.id,
    directory: p.directory,
    confirmed: true,
  });
  let ran = false;
  core.runtime.run = async () => {
    ran = true;
    return "ok";
  };
  await core.turn(core.s.msg(messageId));
  assert.equal(ran, false);
  assert.match(core.s.messages("main").at(-1)!.text, /项目连接已更改/);
});
test("starting a chat is atomic and retrying the first message returns the same receipt", async (t) => {
  const { core, url } = await setup(t);
  installAssistant(core);
  const post = async (body: object) =>
    fetch(url + "/conversations/start", {
      method: "POST",
      headers: { "X-Suo": "1", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const request = {
    chat: { work_in: defaultProjectId, workspace: "new" },
    ...input("test"),
  };
  const failed = await post({ ...request, agent: { permission: "invalid" } });
  assert.ok(!failed.ok);
  assert.equal(core.s.all("chat").length, 1);
  const first = await post(request);
  const ack = (await first.json()) as { chat: string };
  assert.equal(first.status, 200, JSON.stringify(ack));
  assert.deepEqual(await (await post(request)).json(), ack);
  assert.equal(core.s.all("chat").length, 2);
  assert.ok(core.s.need(ack.chat).copy);
  assert.equal((await post({ ...request, text: "other" })).status, 409);
});
