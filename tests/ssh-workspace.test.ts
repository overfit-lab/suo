import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import {
  closeSshHosts,
  scanHostKey,
  sshHosts,
  trustedHostKey,
} from "../packages/host/ssh.ts";
import {
  currentWorkspace,
  workspaceContext,
} from "../packages/permissions/projects.ts";
import { fixture } from "./fixture.ts";
import { KEY_ONE, KEY_TWO, bindRemote, fakeSsh } from "./sshFixture.ts";

function remoteFolder(t: TestContext, extra = true) {
  const folder = mkdtempSync(join(tmpdir(), "suo-remote-dir-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "example.txt"), "one");
  if (extra) {
    writeFileSync(join(folder, ".env"), "secret");
    writeFileSync(join(folder, "hardbase.txt"), "linked");
    symlinkSync("example.txt", join(folder, "link.txt"));
    linkSync(join(folder, "hardbase.txt"), join(folder, "hard.txt"));
  }
  return folder;
}

test("SSH projects require host key confirmation and share pooled remote tools", async (t) => {
  const ssh = fakeSsh(t);
  const folder = remoteFolder(t);
  const { core } = fixture(t);
  const { project, projectChat } = await bindRemote(core, {
    target: "host.example",
    port: 2222,
    user: "dev",
    folder,
  });
  assert.equal(project.projectKind, "ssh");
  assert.equal(project.target, "host.example");
  assert.equal(project.port, 2222);
  assert.equal(project.user, "dev");
  assert.equal(project.folder, folder);
  assert.equal(project.directory, realpathSync(folder));
  const trusted = trustedHostKey(core.s, "host.example", 2222);
  assert.ok(trusted);
  assert.match(project.identity, /^\d+:\d+@SHA256:/);
  assert.equal(project.identity.split("@")[1], trusted.fingerprint);
  assert.equal(project.namespace, "ssh:dev@host.example:2222");
  const grant = currentWorkspace(core.s, projectChat);
  assert.equal(grant.ssh?.target, "host.example");
  assert.equal(
    workspaceContext(core.s, grant).title,
    `dev@host.example:${folder}`,
  );

  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const tools = registry(core, projectChat, uid(), ctrl.signal);
  const read = await tools.read.call({ path: "example.txt" });
  assert.equal(read.text, "one");
  const written = await tools.write.call({
    path: "new.txt",
    content: "hello remote",
  });
  assert.equal(written.ok, true);
  const edited = await tools.edit.call({
    path: "new.txt",
    edits: [{ oldText: "remote", newText: "ssh" }],
  });
  assert.equal(edited.ok, true);
  const reread = await tools.read.call({ path: "new.txt" });
  assert.equal(reread.text, "hello ssh");
  writeFileSync(join(folder, "new.txt"), "outside");
  await assert.rejects(
    tools.edit.call({
      path: "new.txt",
      edits: [{ oldText: "ssh", newText: "again" }],
    }),
    /Could not find/,
  );
  await assert.rejects(tools.read.call({ path: ".env" }), /Hidden paths and credentials are not accessible/);
  await assert.rejects(tools.read.call({ path: "link.txt" }), /Path does not exist or its type is not allowed/);
  await assert.rejects(tools.read.call({ path: "hard.txt" }), /Path does not exist or its type is not allowed/);
  await assert.rejects(tools.read.call({ path: "/etc/passwd" }), /Only workspace-relative paths are accepted/);
  const found = await tools.grep.call({ query: "one" });
  assert.equal(found.items[0].path, "example.txt");
  const listed = await tools.find.call({ query: "new" });
  assert.ok(listed.items.some((item: any) => item.path === "new.txt"));
  const deletion = tools.bash.call({ command: "rm example.txt" });
  let approval: any;
  for (let i = 0; i < 100 && !approval; i++) {
    await sleep(10);
    approval = core.s
      .byStatus("approval", "pending")
      .find((row: any) => row.details?.name === "bash");
  }
  assert.ok(approval);
  assert.equal(approval.details.directory, realpathSync(folder));
  assert.ok(approval.details.namespace);
  await core.decide(approval.id, true, approval.hash, approval.revision);
  const removed = await deletion;
  assert.equal(removed.status, "completed");
  assert.equal(existsSync(join(folder, "example.txt")), false);
  const ran = await tools.bash.call({ command: "pwd" });
  assert.equal(ran.status, "completed");
  assert.equal(ran.output.trim(), realpathSync(folder));
  const cancelled = await tools.bash.call(
    { command: "sleep 30" },
    AbortSignal.timeout(150),
  );
  assert.equal(cancelled.status, "cancelled");
  const sshSkill = core.skills.learn(projectChat, {
    title: "远程拒绝",
    description: "不应在 SSH 工作区运行",
    program: "export function main(){return {status:'ok'}}",
    test: "export function main(){return true}",
  });
  await action(core, projectChat, "skill.authorize", {
    id: sshSkill.id,
    hash: sshSkill.hash,
    confirmed: true,
  });
  await assert.rejects(
    core.skills.run(projectChat, sshSkill.id, "program", {}),
    /Skill programs cannot run in an SSH workspace/,
  );
  assert.equal(ssh.calls().length, 1);
});

test("changed remote folder invalidates the grant and changed host key rejects connections", async (t) => {
  const ssh = fakeSsh(t);
  const folder = remoteFolder(t, false);
  const { core } = fixture(t);
  const { projectChat } = await bindRemote(core, {
    target: "host.example",
    port: 2200,
    folder,
  });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  renameSync(folder, folder + "-old");
  mkdirSync(folder);
  writeFileSync(join(folder, "example.txt"), "new machine");
  assert.equal(
    currentWorkspace(core.s, projectChat).ssh?.target,
    "host.example",
  );
  await assert.rejects(
    registry(core, projectChat, uid(), ctrl.signal).read.call({
      path: "example.txt",
    }),
    (error: any) =>
      error.statusCode === 409 && /Directory changed; authorize again/.test(error.message),
  );
  closeSshHosts(core.s);
  ssh.setKey(KEY_TWO);
  await assert.rejects(
    registry(core, projectChat, uid(), ctrl.signal).read.call({
      path: "example.txt",
    }),
    (error: any) =>
      error.statusCode === 403 && /Remote host key changed; connection refused/.test(error.message),
  );
});

test("SSH connection failures are classified without fallback", async (t) => {
  fakeSsh(t);
  const folder = remoteFolder(t, false);
  const { core } = fixture(t);
  const cases: [string, RegExp][] = [
    ["dns.invalid", /Cannot resolve SSH host name/],
    ["auth.invalid", /SSH authentication failed/],
    ["nopython.invalid", /python3/],
    ["timeout.invalid", /SSH host connection timed out/],
  ];
  for (const [target, pattern] of cases) {
    const scanned = await scanHostKey(target, 22);
    const record = await import("../packages/host/ssh.ts").then((module) =>
      module.trustHostKey(core.s, {
        target,
        port: 22,
        fingerprint: scanned.fingerprint,
        keyType: scanned.keyType,
        publicKey: scanned.publicKey,
      }),
    );
    assert.ok(record);
    await assert.rejects(
      sshHosts(core.s).host({ target, port: 22, folder }, "main"),
      pattern,
    );
  }
});

test("idle SSH connections are recycled and re-established on demand", async (t) => {
  const ssh = fakeSsh(t);
  process.env.SUO_SSH_IDLE_MS = "80";
  t.after(() => delete process.env.SUO_SSH_IDLE_MS);
  const folder = remoteFolder(t, false);
  const { core } = fixture(t);
  const { projectChat } = await bindRemote(core, {
    target: "idle.example",
    port: 2222,
    folder,
  });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const tools = registry(core, projectChat, uid(), ctrl.signal);
  await tools.read.call({ path: "example.txt" });
  assert.equal(ssh.calls().length, 1);
  await sleep(250);
  await tools.read.call({ path: "example.txt" });
  assert.equal(ssh.calls().length, 2);
});
