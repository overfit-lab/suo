import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, idle } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";

const directoryTask = { auto: true, access: { workspace: "read" } };

test("limits update live and a full directory pool leaves other work free to start", async (t) => {
  const { core } = fixture(t);
  const configure = (projectWorkers: string) =>
    action(core, "main", "config", {
      values: { projectWorkers },
    });
  await assert.rejects(configure("65"));
  await assert.rejects(configure("-1"));
  await configure("1");
  const gate = Promise.withResolvers<void>();
  const started: string[] = [];
  core.runtime.run = async (req) => {
    started.push(req.input);
    await gate.promise;
    return "完成";
  };
  for (let i = 0; i < 3; i++) core.task("main", `目录 ${i}`, directoryTask);
  core.task("main", "总结", { auto: true });
  core.drain();
  try {
    await t.waitFor(() => assert.equal(started.length, 2));
    assert.equal(started.filter((text) => text.startsWith("目录")).length, 1);
    assert.ok(started.includes("总结"));
    await configure("2");
    await t.waitFor(() => assert.equal(started.length, 3));
    assert.equal(started.filter((text) => text.startsWith("目录")).length, 2);
    await configure("0");
    await t.waitFor(() => assert.equal(started.length, 4));
  } finally {
    gate.resolve();
    await idle(core);
  }
});
