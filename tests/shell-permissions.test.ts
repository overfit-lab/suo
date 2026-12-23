import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { action } from "../packages/core/commands.ts";
import { activityFor } from "../packages/core/activity.ts";
import { actionsFor } from "../packages/context/actions.ts";
import { commandEffect, verdict } from "./tools.ts";
import { expireApproval } from "../packages/policy/expire.ts";
import { commandOf, subjectOf } from "../packages/runtimes/progress.ts";
import { registry } from "./tools.ts";
import { fixture } from "./fixture.ts";

async function setup(t: TestContext) {
  const { core } = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), "suo-shell-perm-"));
  const other = mkdtempSync(join(tmpdir(), "suo-shell-other-"));
  const ctrl = new AbortController();
  t.after(() => {
    ctrl.abort();
    rmSync(directory, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });
  const { id } = await action(core, "main", "project.add", { title: "主项目" });
  await action(core, "main", "project.bind", {
    id,
    confirmed: true,
    directory,
  });
  const otherChat = core.conversations.new({ title: "其他项目" }).id;
  const { id: otherId } = await action(core, otherChat, "project.add", {
    title: "其他项目",
  });
  await action(core, otherChat, "project.bind", {
    id: otherId,
    confirmed: true,
    directory: other,
  });
  const chat = core.conversations.new({ projectId: id }).id;
  const run = core.s.put("run", {
    conversationId: chat,
    status: "running",
  });
  const tools = registry(
    core,
    chat,
    run.id,
    AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]),
  );
  return { core, chat, run, tools, directory, other };
}

test("shell tracks project targets through assignments, directory stacks and pipelines", async (ctx) => {
  const { core, directory, other } = await setup(ctx);
  const effect = (command: string) => commandEffect(core.s, directory, command);
  symlinkSync(other, join(directory, "linked"), "dir");
  for (const command of [
    `dest='${other}'; echo hello > "\${dest}/new"`,
    `dest='${other}'; cd "$dest" && touch new`,
    `pushd '${other}'; pushd '${directory}'; popd; touch new`,
    `cd '${other}'; cd '${directory}'; cd -; touch new`,
    "find linked/ -type f -print0 | xargs -0 rm",
    `printf '%s\\n' '${other}/new' | sort | xargs -n 1 touch`,
    "cat .env && echo bad > linked/new",
    "echo bad > linked/new; cat .env",
    "echo bad > linked/.env",
  ]) assert.throws(() => effect(command), /target project/i, command);
  for (const command of [
    `pushd '${other}'; popd; touch local`,
    `dest=local; (dest='${other}'); touch "$dest"`,
    `cd '${other}' | cat; touch local`,
  ]) assert.equal(effect(command), "change", command);
  assert.equal(effect('file=.env; cat "$file"'), "credentials");
  assert.equal(effect('echo hello > "$UNKNOWN"'), "irreversible");
  assert.equal(effect('python3 -c "print(\'$UNKNOWN\')"'), "irreversible");
});

test("Python inline reads require literal paths and known operations", async (ctx) => {
  const { core, directory } = await setup(ctx);
  writeFileSync(join(directory, ".env"), "");
  symlinkSync(".env", join(directory, "settings"));
  for (const [script, expected] of [
    ["print(1 + 2)", "read"],
    ['print(len(open("file.txt", "rb").read()))', "read"],
    ['open("settings").readlines()', "credentials"],
    ['open("file.txt", "w").write("hello")', "irreversible"],
    ['open(input()).read()', "irreversible"],
    ['print(1); unknown()', "irreversible"],
    ['print(', "irreversible"],
  ]) {
    const command = `python3 -c '${script}'`;
    assert.equal(commandEffect(core.s, directory, command), expected, command);
  }
});

test("changing a directory link during approval stops the pending write", async (ctx) => {
  const { core, chat, directory, other, run } = await setup(ctx);
  core.conversations.change(chat, { permission: "ask" });
  const alias = join(directory, "linked");
  symlinkSync(directory, alias, "dir");
  const tools = registry(core, chat, run.id, AbortSignal.timeout(5000));
  const pending = tools.bash.call({ command: "echo hi > linked/new" });
  const [row] = core.s.byStatus("approval", "pending");
  unlinkSync(alias);
  symlinkSync(other, alias, "dir");
  await assert.rejects(core.decide(row.id, true, row.hash, row.revision, { scope: "project" }), { statusCode: 409 });
  assert.deepEqual(core.snapshot().norms, []);
  await core.decide(row.id, true, row.hash, row.revision);
  await assert.rejects(pending, /target project/i);
  assert.equal(existsSync(join(other, "new")), false);
});

test("denied and expired bash operations keep command subject, error reason, and distinct status", async (t) => {
  const { core, chat, run, tools, other } = await setup(t);

  const deniedCmd = `echo bad > '${other}/file.txt'`;
  await assert.rejects(tools.bash.call({ command: deniedCmd }), {
    statusCode: 403,
  });

  const expiringCmd = "rm notes.txt";
  const pendingCall = tools.bash.call({ command: expiringCmd });
  const approvals = core.s.byStatus("approval", "pending");
  assert.equal(approvals.length, 1);
  expireApproval(core.s, approvals[0]);
  core.waiting.get(approvals[0].id)?.(false);
  await assert.rejects(pendingCall, {
    statusCode: 408,
    message: "Approval expired",
  });

  const activity = activityFor(core.s, chat, [], run.id).get(run.id)!;
  assert.equal(activity.steps.length, 2);
  assert.equal(activity.steps[0].status, "denied");
  assert.equal(activity.steps[0].subject, deniedCmd);
  assert.equal(activity.steps[0].command, deniedCmd);
  assert.match(activity.steps[0].error || "", /target project/i);
 
  assert.equal(activity.steps[1].status, "expired");
  assert.equal(activity.steps[1].subject, expiringCmd);
  assert.equal(activity.steps[1].command, expiringCmd);
  assert.equal(activity.steps[1].error, "Approval expired");

  const summary = actionsFor(core.s, chat, [{ runId: run.id }])!;
  assert.equal(summary.length, 2);
  assert.equal(summary[0].outcome, "denied");
  assert.equal(summary[0].subject, deniedCmd);
  assert.match(summary[0].error || "", /target project/i);
  assert.equal(summary[1].outcome, "expired");
  assert.equal(summary[1].subject, expiringCmd);
  assert.equal(summary[1].error, "Approval expired");
});

test("subjectOf formats bash commands cleanly and preserves search privacy", async (t) => {
  const { core } = fixture(t);
  const longCmd = "echo " + "x".repeat(200);
  const summary = subjectOf(core.s, "bash", { command: `  a\n\tb   ${longCmd}` });
  assert.ok(summary);
  assert.equal(summary.length, 160);
  assert.ok(summary.startsWith("a b echo "));
  assert.ok(summary.endsWith("…"));
  assert.equal(
    commandOf("bash", { command: `  a\n\tb   ${longCmd}` }),
    `  a\n\tb   ${longCmd}`,
  );
  assert.equal(commandOf("read", { command: "ignored" }), undefined);
  assert.equal(subjectOf(core.s, "find", { path: "src/app.ts" }), "app.ts");
  assert.equal(subjectOf(core.s, "grep", { path: "packages/core" }), "core");
  assert.equal(
    subjectOf(core.s, "history_search", { query: "private term" }),
    undefined,
  );
});

test("shell analysis keeps safe readers readable and treats opaque interpreter code conservatively", async (t) => {
  const { core, directory, other } = await setup(t);
  writeFileSync(join(directory, "file.txt"), "hello\n");

  const readCommands = [
    'rg -n "secret" .',
    'rg -n ".env" .',
    'rg -e "secret" src',
    'git grep "credentials"',
    "git log --grep=secret",
    "cat packages/storage/credentials.ts",
    "cat src/secret.py",
    "sed -n '1,20p' file.txt",
    "jq -r '.name' package.json",
    "yq '.name' config.yaml",
    "base64 file.txt",
  ];
  for (const command of readCommands) {
    assert.equal(commandEffect(core.s, directory, command), "read", command);
  }

  for (const command of [
    "sed -i 's/a/b/' file.txt",
    "yq -i '.a = 1' config.yaml",
  ]) {
    const effect = commandEffect(core.s, directory, command);
    assert.equal(effect, "change", command);
    assert.equal(verdict("auto", effect), "allow", command);
  }

  for (const command of [
    "python3 -c 'xs = [1, 2]; xs.remove(1)'",
    "node -e 'queue.put(1)'",
    "python3 script.py",
    "bash script.sh",
  ]) {
    const effect = commandEffect(core.s, directory, command);
    assert.equal(effect, "irreversible", command);
    assert.equal(verdict("auto", effect), "ask", command);
  }
  assert.equal(commandEffect(core.s, directory, "python3 --version"), "read");

  for (const [command, expected] of [
    ["cat .env", "credentials"],
    ["cat credentials.json", "credentials"],
    ["cat secrets.yaml", "credentials"],
    ["python3 -c 'open(\".env\").read()'", "credentials"],
    ['python3 -c \'import os; os.remove("a.txt")\'', "irreversible"],
    ['node -e \'fs.rmSync("a.txt")\'', "irreversible"],
    [
      'python3 -c \'import requests; requests.post("https://example.invalid")\'',
      "irreversible",
    ],
    ["node -e 'fetch(url, { method: \"POST\" })'", "irreversible"],
  ] as const) {
    assert.equal(commandEffect(core.s, directory, command), expected, command);
  }

  // Copying from another project into the current project is allowed;
  // copying into another project is still rejected.
  assert.equal(
    commandEffect(core.s, directory, `cp '${other}/file.txt' ./copy.txt`),
    "change",
  );
  assert.equal(
    commandEffect(core.s, directory, `cp -t ./dest '${other}/file.txt'`),
    "change",
  );
  assert.throws(
    () => commandEffect(core.s, directory, `cp ./file.txt '${other}/copy.txt'`),
    /target project/i,
  );
  assert.throws(
    () => commandEffect(core.s, directory, `cp -t '${other}' ./file.txt`),
    /target project/i,
  );
});
