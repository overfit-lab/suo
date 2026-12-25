import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fixture, input } from "./fixture.ts";
import { bindRemote, fakeSsh } from "./sshFixture.ts";
import { action } from "../packages/core/commands.ts";
import { registry } from "./tools.ts";
import { renderTurn } from "../packages/runtimes/prompt.ts";
import { uid } from "../packages/storage/index.ts";
import type { Suo } from "../packages/core/index.ts";

function folder(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "suo-guidance-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function put(root: string, path: string, text: string) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, text);
}
function skill(root: string, description: string) {
  const dir = join(root, ".agents/skills/check");
  put(
    dir,
    "SKILL.md",
    `---\nname: review\ndescription: >\n  ${description}\n  before delivery\n---\nPRIVATE SKILL BODY`,
  );
  put(dir, "references/help.md", `reference for ${description}`);
  return dir;
}
async function turn(core: Suo, chat = "main") {
  const { messageId } = core.conversations.send(chat, input("review this"));
  await core.turn(core.s.msg(messageId));
  const answer = core.s.messages(chat).at(-1)!;
  assert.equal(core.s.msg(messageId).status, "done", answer.text);
  return answer.text;
}

test("a worker receives only its assigned workspace, with ordered instructions and a lazy skill index", async (t) => {
  const { core, home } = fixture(t);
  const dir = folder(t);
  put(home, "workspace/AGENTS.md", "wrong workspace");
  put(home, "AGENTS.md", "user convention");
  put(
    dir,
    "AGENTS.override.md",
    "project convention\n@docs/check.md\n`@skip.md`\n<!-- hidden-comment -->",
  );
  put(dir, "AGENTS.md", "shadowed");
  put(dir, "CLAUDE.local.md", "local convention");
  put(dir, "docs/check.md", "imported rule\n@../AGENTS.override.md");
  put(dir, "skip.md", "hidden example");
  skill(dir, "check references");
  const project = await action(core, "main", "project.add", { title: "文档" });
  await action(core, "main", "project.bind", {
    id: project.id,
    confirmed: true,
    directory: dir,
  });
  const responses: string[] = [];
  core.runtime.run = async ({ context, tools, input }) => {
    const prompt = renderTurn(context, input);
    responses.push(prompt);
    if (context.workspace) {
      const doc = await tools.workspace_skill.call({ name: "review" });
      const ref = await tools.workspace_skill.call({
        name: "review",
        file: "references/help.md",
      });
      return doc.text + ref.text;
    }
    return tools.workspace_skill ? "unexpected skill" : "isolated";
  };
  const task = core.task("main", "查阅", {
    projectId: project.id,
    notify: "none",
  });
  await core.background(core.controlTask(task.id, "start"));
  assert.match(
    responses[0],
    /user convention[\s\S]*project convention[\s\S]*imported rule[\s\S]*local convention[\s\S]*查阅/,
  );
  assert.equal(responses[0].match(/project convention/g)?.length, 1);
  assert.match(responses[0], /review.*check references before delivery/);
  assert.doesNotMatch(
    responses[0],
    /shadowed|wrong workspace|PRIVATE SKILL BODY|hidden example|hidden-comment/,
  );
  assert.match(
    core.s.need(task.id).result,
    /PRIVATE SKILL BODYreference for check references/,
  );
  const isolated = core.task("main", "独立", { notify: "none" });
  await core.background(core.controlTask(isolated.id, "start"));
  assert.doesNotMatch(
    responses.at(-1)!,
    /project convention|wrong workspace|check references/,
  );
  assert.equal(core.s.need(isolated.id).result, "isolated");
});

test("a new directory supplies scoped instructions on first use and local tools accept absolute and ~/ paths", async (t) => {
  const { core, home } = fixture(t);
  const root = join(home, "workspace");
  put(root, "src/CLAUDE.md", "source rule");
  put(root, "src/lib/AGENTS.md", "library rule");
  put(root, "src/lib/a.txt", "text");
  skill(root, "main skill");
  const outside = folder(t);
  put(outside, "hello.txt", "outside content");
  const fakeUserHome = folder(t);
  put(fakeUserHome, "home-note.txt", "from home");
  const prevHome = process.env.HOME;
  process.env.HOME = fakeUserHome;
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  });
  const tools = registry(core, "main", uid(), t.signal);
  assert.equal(tools.workspace_request, undefined);
  const read = () => tools.read.call({ path: "src/lib/a.txt" });
  assert.match(JSON.stringify(await read()), /source rule.*library rule/);
  assert.doesNotMatch(JSON.stringify(await read()), /source rule|library rule/);
  const absRead = await tools.read.call({ path: join(outside, "hello.txt") });
  assert.equal(absRead.text, "outside content");
  const homeRead = await tools.read.call({ path: "~/home-note.txt" });
  assert.equal(homeRead.text, "from home");
  const outsideWrite = join(outside, "nested/created.txt");
  const pendingWrite = tools.write.call({
    path: outsideWrite,
    content: "outside",
  });
  await t.waitFor(() =>
    assert.equal(core.s.byStatus("approval", "pending").length, 1),
  );
  const [outsideApproval] = core.s.byStatus("approval", "pending");
  await core.decide(
    outsideApproval.id,
    false,
    outsideApproval.hash,
    outsideApproval.revision,
  );
  await assert.rejects(pendingWrite, /not authorized/);
  const insideWrite = join(root, "nested/created.txt");
  const written = await tools.write.call({
    path: insideWrite,
    content: "created directly",
  });
  assert.equal(written.ok, true);
  const edited = await tools.edit.call({
    path: insideWrite,
    edits: [{ oldText: "created", newText: "updated" }],
  });
  assert.equal(edited.ok, true);
  assert.equal(
    (await tools.read.call({ path: insideWrite })).text,
    "updated directly",
  );
  const listed = await tools.ls.call({ path: outside });
  assert.ok(listed.items.some((item: { path: string }) => item.path.endsWith("hello.txt")));
});

for (const remote of [false, true]) {
  test(`${remote ? "SSH" : "local"} project chat and read-only worker keep skill access inside the mount`, async (t) => {
    if (remote) fakeSsh(t);
    const { core, home } = fixture(t);
    const parent = folder(t);
    const dir = join(parent, "repo");
    put(home, "workspace/AGENTS.md", "wrong workspace");
    put(parent, "AGENTS.md", "unassigned rule");
    put(parent, "secret.txt", "outside file");
    put(dir, "AGENTS.md", "  \n");
    put(dir, "CLAUDE.md", "chosen rule\n@../AGENTS.md\n@link.md\n@.env");
    put(dir, ".env", "secret value");
    put(dir, "src/AGENTS.md", "nested rule");
    put(dir, "src/code", "hello");
    const base = skill(dir, "test locally");
    put(base, ".env", "skill secret");
    put(base, "credentials.json", "sensitive skill file");
    put(
      dir,
      ".agents/skills/bad/SKILL.md",
      "---\nname: invalid\ndescription: [broken\n---\nmalformed skill",
    );
    symlinkSync(join(parent, "AGENTS.md"), join(dir, "link.md"));
    symlinkSync(parent, join(base, "external"), "dir");
    symlinkSync(base, join(dir, ".agents/skills/alias"), "dir");
    linkSync(join(parent, "secret.txt"), join(base, "hard.txt"));
    let chat: string;
    if (remote) {
      chat = (
        await bindRemote(core, {
          target: "remote.example",
          port: 22,
          folder: dir,
        })
      ).projectChat;
    } else {
      const { id } = await action(core, "main", "project.add", {
        title: "脚本",
      });
      await action(core, "main", "project.bind", {
        id,
        directory: dir,
        confirmed: true,
      });
      chat = core.conversations.new({ projectId: id }).id;
    }
    core.runtime.run = async ({ context, input }) => renderTurn(context, input);
    const prompt = await turn(core, chat);
    assert.match(prompt, /chosen rule[\s\S]*review: test locally/);
    assert.doesNotMatch(
      prompt,
      /wrong workspace|unassigned rule|secret value|nested rule|PRIVATE SKILL BODY|malformed skill/,
    );
    const projectId = core.s.need(chat).projectId;
    const worker = core.task("main", "查看", {
      projectId,
      access: { workspace: "read" },
    });
    const tools = registry(core, "main", uid(), t.signal, { worker });
    assert.equal(tools.write, undefined);
    assert.equal(tools.bash, undefined);
    assert.match(
      JSON.stringify(await tools.read.call({ path: "src/code" })),
      /nested rule/,
    );
    const fetch = (file: string) =>
      tools.workspace_skill.call({ name: "review", file });
    assert.match(
      (await fetch("references/help.md")).text,
      /reference for test locally/,
    );
    await assert.rejects(tools.workspace_skill.call({ name: "invalid" }));
    for (const path of [
      "../bad/SKILL.md",
      "/etc/passwd",
      "external/secret.txt",
      ".env",
      "credentials.json",
      "..\\secret.txt",
    ]) {
      await assert.rejects(fetch(path), `unexpected access to ${path}`);
    }
    await assert.rejects(tools.workspace_guide.call({ path: ".." }));
    await action(core, "main", "project.unbind", { id: projectId });
    await assert.rejects(fetch("SKILL.md"), /[Aa]uthoriz/);
  });
}

test("an ACP conversation skips unchanged workspace context and delivers incremental rule and skill updates", async (t) => {
  const { core, home } = fixture(t);
  const root = join(home, "workspace");
  core.runtime.adapters.codex = [
    process.execPath,
    resolve("tests/session-agent.mjs"),
  ];
  core.conversations.change("main", { backend: "codex" });
  put(root, "AGENTS.md", "标签甲");
  skill(root, "标签乙");
  const first = JSON.parse(await turn(core));
  assert.deepEqual(first.labels, ["标签甲", "标签乙"]);
  const next = JSON.parse(await turn(core));
  assert.equal(next.sessionId, first.sessionId);
  assert.equal(next.labels, null);
  put(root, "AGENTS.md", "标签丙");
  const changed = JSON.parse(await turn(core));
  assert.equal(changed.sessionId, first.sessionId);
  assert.deepEqual(changed.labels, ["标签丙"]);
  skill(root, "标签丁");
  const fresh = JSON.parse(await turn(core));
  assert.equal(fresh.sessionId, first.sessionId);
  assert.deepEqual(fresh.labels, ["标签丁"]);
});

test("Pi receives project files as task context and obtains the selected skill on demand", async (t) => {
  const { backend, reply } = await import("./chatStream.ts");
  const { core, home } = fixture(t);
  const root = join(home, "workspace");
  put(root, "AGENTS.md", "run this project's tests");
  skill(root, "check tests");
  put(root, "src/AGENTS.md", "source conventions");
  put(root, "src/a.ts", "export {};");
  core.runtime.setKey("opencode-go", "fixture");
  core.conversations.change("main", { backend });
  const calls: import("./chatStream.ts").Payload[] = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (url, init) => {
    calls.push(
      (await new Request(
        url,
        init,
      ).json()) as import("./chatStream.ts").Payload,
    );
    return calls.length === 1
      ? reply([
          { name: "workspace_skill", args: { name: "review" } },
          { name: "read", args: { path: "src/a.ts" } },
        ])
      : reply("done");
  };
  assert.equal(await turn(core), "done");
  const opening = calls[0].messages;
  const user = opening.find((row) => row.role === "user")!.content;
  assert.match(
    user,
    /run this project's tests[\s\S]*review: check tests before delivery[\s\S]*review this/,
  );
  assert.doesNotMatch(
    JSON.stringify(opening),
    /PRIVATE SKILL BODY|source conventions/,
  );
  assert.doesNotMatch(opening[0].content, /run this project's tests/);
  assert.match(
    JSON.stringify(calls[1].messages),
    /PRIVATE SKILL BODY[\s\S]*source conventions/,
  );
});

test("commands, computed tool results and pre-edit checks expose nested instructions", async (t) => {
  const { core, home } = fixture(t);
  const root = join(home, "workspace");
  put(root, "AGENTS.md", "global for project");
  put(root, "src/AGENTS.md", "shared rule");
  put(root, "src/ui/AGENTS.md", "edit carefully");
  put(root, "docs/AGENTS.md", "write in Chinese");
  put(root, "docs/example.txt", "abc");
  const tools = registry(core, "main", uid(), t.signal);
  const command = await tools.bash.call({ command: "cd src && pwd" });
  assert.match(command.workspaceGuide, /shared rule/);
  const preview = await tools.workspace_guide.call({ path: "src/ui" });
  assert.match(
    preview.text,
    /global for project[\s\S]*shared rule[\s\S]*edit carefully/,
  );
  const result = await tools.read.call({ path: "docs/example.txt" });
  assert.equal(result.text.length, 3);
  assert.match(result.workspaceGuide, /write in Chinese/);
});

test("long rules and multi-byte skill files stay paged, with no access through linked skill roots", async (t) => {
  const { core, home } = fixture(t);
  const root = join(home, "workspace");
  put(root, "AGENTS.md", "文".repeat(24000) + "end of file");
  const dir = skill(root, "校对中文");
  const reference = "知识😀".repeat(6100);
  put(dir, "references/long.md", reference);
  const tools = registry(core, "main", uid(), t.signal);
  const guide = await tools.workspace_guide.call({});
  assert.ok(guide.nextOffset > 0);
  let rest = guide;
  while (rest.nextOffset !== null)
    rest = await tools.workspace_guide.call({ offset: rest.nextOffset });
  assert.match(rest.text, /truncated[\s\S]*校对中文/);
  assert.doesNotMatch(rest.text, /end of file|\uFFFD/);
  let text = "";
  for (;;) {
    const page = await tools.workspace_skill.call({
      name: "review",
      file: "references/long.md",
      offset: text.length,
    });
    text += page.text;
    if (page.nextOffset === null) break;
    assert.equal(page.nextOffset, text.length);
  }
  assert.equal(text, reference);
  const external = folder(t);
  skill(external, "other project");
  rmSync(join(root, ".agents"), { recursive: true });
  symlinkSync(join(external, ".agents"), join(root, ".agents"), "dir");
  await assert.rejects(tools.workspace_skill.call({ name: "review" }));
  const next = registry(core, "main", uid(), t.signal);
  await assert.rejects(next.workspace_skill.call({ name: "review" }));
});

test("global skills in ~/.suo/skills and ~/.agents/skills are indexed with workspace > suo > user precedence", async (t) => {
  const { core, home } = fixture(t);
  const fakeUserHome = folder(t);
  const prevHome = process.env.HOME;
  process.env.HOME = fakeUserHome;
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  });

  // 1. User global skill (~/.agents/skills)
  put(
    join(fakeUserHome, ".agents/skills/user-only"),
    "SKILL.md",
    "---\nname: user-only\ndescription: user global skill\n---\nUSER GLOBAL BODY",
  );
  put(
    join(fakeUserHome, ".agents/skills/user-only"),
    "references/note.md",
    "USER GLOBAL REF",
  );
  put(
    join(fakeUserHome, ".agents/skills/shared"),
    "SKILL.md",
    "---\nname: shared\ndescription: from user home\n---\nFROM USER HOME",
  );

  // 2. Suo global skill (~/.suo/skills)
  put(
    join(home, "skills/suo-only"),
    "SKILL.md",
    "---\nname: suo-only\ndescription: suo global skill\n---\nSUO GLOBAL BODY",
  );
  put(
    join(home, "skills/shared"),
    "SKILL.md",
    "---\nname: shared\ndescription: from suo home\n---\nFROM SUO HOME",
  );
  put(
    join(home, "skills/overridden"),
    "SKILL.md",
    "---\nname: overridden\ndescription: from suo home\n---\nOVER FROM SUO",
  );

  // 3. Workspace skill (<workspace>/.agents/skills)
  const ws = join(home, "workspace");
  put(
    join(ws, ".agents/skills/overridden"),
    "SKILL.md",
    "---\nname: overridden\ndescription: from workspace\n---\nOVER FROM WORKSPACE",
  );

  const tools = registry(core, "main", uid(), t.signal);
  const guide = await tools.workspace_guide.call({});
  assert.match(guide.text, /user-only: user global skill/);
  assert.match(guide.text, /suo-only: suo global skill/);
  assert.match(guide.text, /shared: from suo home/);
  assert.match(guide.text, /overridden: from workspace/);

  const userDoc = await tools.workspace_skill.call({ name: "user-only" });
  assert.match(userDoc.text, /USER GLOBAL BODY/);
  const userRef = await tools.workspace_skill.call({
    name: "user-only",
    file: "references/note.md",
  });
  assert.equal(userRef.text, "USER GLOBAL REF");

  const suoDoc = await tools.workspace_skill.call({ name: "suo-only" });
  assert.match(suoDoc.text, /SUO GLOBAL BODY/);

  const sharedDoc = await tools.workspace_skill.call({ name: "shared" });
  assert.match(sharedDoc.text, /FROM SUO HOME/);

  const overDoc = await tools.workspace_skill.call({ name: "overridden" });
  assert.match(overDoc.text, /OVER FROM WORKSPACE/);
});
