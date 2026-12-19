import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  linkSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RemoteConnection, RemoteHost } from "../packages/host/remote.ts";

function agent(t: TestContext) {
  const proc = spawn(
    "python3",
    ["-u", fileURLToPath(new URL("../packages/host/agent.py", import.meta.url))],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const connection = new RemoteConnection(proc);
  t.after(() => connection.close());
  return new RemoteHost(connection, "fp-test");
}

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "suo-ssh-agent-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "normal.txt"), "hello");
  writeFileSync(join(root, "hardbase.txt"), "linked");
  writeFileSync(join(root, ".env"), "secret");
  symlinkSync("normal.txt", join(root, "link.txt"));
  linkSync(join(root, "hardbase.txt"), join(root, "hard.txt"));
  return root;
}

async function dead(pid: number) {
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await sleep(10);
  }
  return false;
}

test("remote agent keeps file hash, atomic replace and path protections", async (t) => {
  const host = agent(t);
  const root = folder(t);
  const info = await host.inspect(root);
  assert.match(info.identity, /^\d+:\d+@fp-test$/);
  const first = await host.readText(root, "normal.txt");
  assert.equal(first.content, "hello");
  const created = await host.writeText(root, "new.txt", "first");
  assert.equal(created.bytes, 5);
  const prior = await host.readText(root, "new.txt");
  await assert.rejects(
    host.writeText(root, "new.txt", "changed", { ...prior, hash: "0".repeat(64) }),
    (error: any) => error.statusCode === 409 && /文件已变更/.test(error.message),
  );
  await host.writeText(root, "new.txt", "second", prior);
  assert.equal((await host.readText(root, "new.txt")).content, "second");
  await assert.rejects(
    host.writeText(root, "new.txt", "third"),
    (error: any) => error.statusCode === 409 && /文件已存在/.test(error.message),
  );
  await assert.rejects(
    host.writeText(root, "bad.txt", "a\0b"),
    /文件过大或包含二进制数据/,
  );
  await assert.rejects(
    host.readText(root, ".env"),
    (error: any) => error.statusCode === 403 && /禁止访问隐藏路径或凭据/.test(error.message),
  );
  await assert.rejects(
    host.readText(root, "link.txt"),
    (error: any) => error.statusCode === 403 && /路径不存在或类型不允许/.test(error.message),
  );
  await assert.rejects(
    host.readText(root, "hard.txt"),
    (error: any) => error.statusCode === 403 && /路径不存在或类型不允许/.test(error.message),
  );
  const link = await host.lstat(root, "link.txt");
  assert.equal(link.symlink, true);
  const listing = await host.readdir(root, ".");
  assert.ok(listing.some((entry) => entry.name === "normal.txt" && !entry.folder));
  await assert.rejects(host.inspect("/"), /独立目录|受保护/);
});

test("remote agent times out and cancels whole process groups", async (t) => {
  const host = agent(t);
  const root = folder(t);
  const signal = new AbortController().signal;
  const quick = host.exec(root, "echo hi && pwd", 5, signal);
  await quick.done;
  assert.equal(quick.state.status, "completed");
  assert.equal(quick.state.exitCode, 0);
  assert.match(quick.state.output, /hi/);
  assert.match(quick.state.output, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const timed = host.exec(root, "sleep 30 & echo $! > child.pid; wait", 1, signal);
  await timed.done;
  assert.equal(timed.state.status, "timeout");
  const pid = Number((await host.readText(root, "child.pid")).content.trim());
  assert.ok(pid > 0);
  assert.equal(await dead(pid), true);

  const controller = new AbortController();
  const running = host.exec(root, "sleep 30 & echo $! > child2.pid; wait", 30, controller.signal);
  let child2 = 0;
  for (let i = 0; i < 100 && !child2; i++) {
    try {
      child2 = Number((await host.readText(root, "child2.pid")).content.trim());
    } catch {
      await sleep(20);
    }
  }
  assert.ok(child2 > 0);
  controller.abort();
  await running.done;
  assert.equal(running.state.status, "cancelled");
  assert.equal(await dead(child2), true);
});
