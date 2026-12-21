import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, idle } from "./fixture.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { action } from "../packages/core/commands.ts";

const directoryTask = { auto: true, access: { workspace: "read" } };

test("seven reviews can start while their parent is still working", async (t) => {
  const { core } = fixture(t);
  const gate = Promise.withResolvers<void>();
  const started = new Set<string>();
  core.runtime.run = async (req) => {
    started.add(req.input);
    if (req.input === "全面审查") {
      for (let i = 1; i <= 7; i++)
        await req.tools.delegate.call({
          task: `检查 ${i}`,
          workspace: "share",
        });
      await gate.promise;
      const results = await req.tools.wait_agents.call({});
      return Object.values(results)
        .map((report: any) => report.result)
        .sort()
        .join(",");
    }
    await gate.promise;
    return req.input;
  };
  const parent = core.task("main", "全面审查", directoryTask);
  core.drain();
  try {
    await t.waitFor(() => assert.equal(started.size, 8));
    assert.equal(core.s.byStatus("task", "running").length, 8);
  } finally {
    gate.resolve();
    await idle(core);
  }
  assert.equal(
    core.s.need(parent.id).result,
    "检查 1,检查 2,检查 3,检查 4,检查 5,检查 6,检查 7",
  );
});

test("limits update live and a full directory pool leaves browser and other work free to start", async (t) => {
  const { core } = fixture(t);
  const configure = (projectWorkers: string, computerWorkers: string) =>
    action(core, "main", "config", {
      values: { projectWorkers, computerWorkers },
    });
  await assert.rejects(configure("65", "0"));
  await assert.rejects(configure("1", "-1"));
  await configure("1", "1");
  const project = await action(core, "main", "project.add", {
    title: "查资料",
    kind: "browser",
  });
  const chat = core.chats.new({ work_in: project.id });
  const browser = registry(core, chat.id, uid(), t.signal);
  const gate = Promise.withResolvers<void>();
  const started: string[] = [];
  core.runtime.run = async (req) => {
    started.push(req.input);
    await gate.promise;
    return "完成";
  };
  for (let i = 0; i < 3; i++) core.task("main", `目录 ${i}`, directoryTask);
  await browser.delegate.call({ task: "搜索 A" });
  await browser.delegate.call({ task: "搜索 B" });
  core.task("main", "总结", { auto: true });
  core.drain();
  try {
    await t.waitFor(() => assert.equal(started.length, 3));
    assert.equal(started.filter((text) => text.startsWith("目录")).length, 1);
    assert.equal(started.filter((text) => text.startsWith("搜索")).length, 1);
    assert.ok(started.includes("总结"));
    await configure("2", "1");
    await t.waitFor(() => assert.equal(started.length, 4));
    assert.equal(started.filter((text) => text.startsWith("目录")).length, 2);
    await configure("0", "0");
    await t.waitFor(() => assert.equal(started.length, 6));
  } finally {
    gate.resolve();
    await idle(core);
  }
});

test(
  "a single directory slot can serve a parent and its children in sequence",
  { timeout: 6000 },
  async (t) => {
    const { core } = fixture(t);
    await action(core, "main", "config", { values: { projectWorkers: "1" } });
    const order: string[] = [];
    core.runtime.run = async (req) => {
      order.push(req.input);
      if (req.input !== "主任务") return req.input;
      const children = await Promise.all(
        ["甲", "乙"].map((task) =>
          req.tools.delegate.call({ task, workspace: "share" }),
        ),
      );
      const reports = await Promise.all(
        children.map(({ id }) => req.tools.wait_agents.call({ ids: id })),
      );
      order.push("汇总");
      return reports
        .map((report, index) => report[children[index].id].result)
        .join("");
    };
    const parent = core.task("main", "主任务", directoryTask);
    await idle(core);
    assert.equal(
      core.s.need(parent.id).result,
      "甲乙",
      core.s.need(parent.id).error,
    );
    assert.equal(order[0], "主任务");
    assert.equal(order.at(-1), "汇总");
  },
);

test(
  "a timed poll returns control with one slot and the parent can then wait to completion",
  { timeout: 5000 },
  async (t) => {
    const { core } = fixture(t);
    await action(core, "main", "config", { values: { projectWorkers: "1" } });
    const stop = Promise.withResolvers<void>();
    core.runtime.run = async (req) => {
      if (req.input === "子任务") {
        await Promise.race([
          stop.promise,
          new Promise((resolve) =>
            req.signal.addEventListener("abort", resolve, { once: true }),
          ),
        ]);
        return "返回结果";
      }
      const child = await req.tools.delegate.call({
        task: "子任务",
        workspace: "share",
      });
      const states = await req.tools.wait_agents.call({
        ids: child.id,
        timeout: 0.05,
      });
      assert.ok(["running", "queued"].includes(states[child.id].status));
      stop.resolve();
      const final = await req.tools.wait_agents.call({ ids: child.id });
      return final[child.id].result;
    };
    const parent = core.task("main", "主任务", directoryTask);
    await idle(core);
    assert.equal(core.s.need(parent.id).result, "返回结果");
  },
);
