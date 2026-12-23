import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Draft } from "../apps/web/src/treeDraft.ts";
import type { TreeItem } from "../apps/web/src/treeModel.ts";
import { deriveProbeForItem } from "../apps/web/src/treeProbe.ts";
import { entries, type Entry } from "../packages/behavior/root.ts";
import { thresholds } from "../packages/contracts/learning.ts";
import { treeCommits, treeDiff } from "../packages/behavior/versions.ts";
import { fixture, idle } from "./fixture.ts";

function indexTree(root: Entry) {
  const byId = new Map<string, TreeItem>();
  function visitRule(
    draft: Draft,
    node: Draft["spec"]["root"],
    path: number[],
    parent: string,
    requires?: Entry["requires"],
  ): TreeItem {
    const id = path.length
      ? `rule:${draft.id}:${path.join(".")}`
      : (draft.id ?? `rule:${parent}`);
    const item: TreeItem = {
      id,
      type: node.type,
      title: path.length ? node.type : draft.title,
      detail: "",
      parent,
      draft,
      path,
      requires: path.length ? undefined : requires,
    };
    item.children = node.children?.map((child, idx) =>
      visitRule(draft, child, [...path, idx], id),
    );
    byId.set(id, item);
    return item;
  }
  function visitEntry(entry: Entry, parent?: string): TreeItem {
    if (entry.rule) {
      return visitRule(
        entry.rule as unknown as Draft,
        (entry.rule as unknown as Draft).spec.root,
        [],
        parent ?? "root",
        entry.requires,
      );
    }
    const item: TreeItem = {
      id: entry.id,
      type: entry.type,
      title: entry.title ?? entry.id,
      detail: entry.description ?? "",
      parent,
      entry,
      group: entry.mount,
      requires: entry.requires,
    };
    const childItems = (entry.children ?? []).map((child) =>
      visitEntry(child, entry.id),
    );
    if (childItems.length) item.children = childItems;
    byId.set(entry.id, item);
    return item;
  }
  visitEntry(root);
  return { byId };
}

test("four-plane topology is trimmed to essential policy and guardrail nodes", (t) => {
  const { core } = fixture(t);
  const root = core.tree.root();
  const byId = new Map([...entries(root)].map((node) => [node.id, node]));
  const childIds = (id: string) =>
    (byId.get(id)?.children ?? []).map((child) => child.id);

  assert.deepEqual(childIds("root"), [
    "safety",
    "context_assembly",
    "dispatch",
    "self_maintenance",
  ]);
  assert.deepEqual(childIds("safety"), ["native", "mcp"]);
  assert.deepEqual(childIds("context_assembly"), [
    "personal_context",
    "wake_context",
    "plan_context",
  ]);
  assert.deepEqual(childIds("self_maintenance"), ["learning_evolution"]);
  for (const dropped of [
    "morning",
    "morning_brief",
    "morning_reminder",
    "expire",
    "clarify",
    "awake_own",
    "followup",
    "base_context",
    "chat_context",
    "worker_context",
  ]) {
    assert.ok(!byId.has(dropped), `${dropped} should be absent from seed`);
  }
});

test("minimal incremental context_assembly adapts to private, shared, automation, plan and worker lanes", async (t) => {
  const { core } = fixture(t);
  const { tree, s } = core;

  // 1. Private interactive chat gets personal incremental providers without wake schedule or plan guide.
  const chatDecision = tree.decide("context", "message", "main", {
    context: { kind: "conversation" },
    conversation: { visibility: "private" },
  });
  for (const field of ["memory", "skills", "tasks", "profile"])
    assert.ok(chatDecision.fields.includes(field), field);
  assert.ok(!chatDecision.fields.includes("schedules"));
  assert.ok(
    !chatDecision.actions.some(
      (a) => a.type === "inject" && String(a.text).includes("只读规划模式"),
    ),
  );

  // 2. Plan mode overlays the plan_context guidance text.
  const planDecision = tree.decide("context", "message", "main", {
    context: { kind: "conversation" },
    conversation: { visibility: "private", permission: "plan" },
  });
  assert.ok(
    planDecision.actions.some(
      (a) => a.type === "inject" && String(a.text).includes("只读规划模式"),
    ),
  );

  // 3. Shared chat isolates all personal and wake providers.
  const sharedDecision = tree.decide("context", "message", "main", {
    context: { kind: "conversation" },
    conversation: { visibility: "shared" },
  });
  assert.deepEqual(sharedDecision.fields, []);

  // 4. Automation wake overlays schedules & intentions alongside personal context.
  const wakeDecision = tree.decide("context", "message", "main", {
    context: { kind: "automation" },
    conversation: { visibility: "private" },
  });
  assert.ok(wakeDecision.fields.includes("schedules"));
  assert.ok(wakeDecision.fields.includes("intentions"));
  assert.ok(wakeDecision.fields.includes("memory"));

  // 5. Background worker isolates personal context by default and receives custom inject rules when authored.
  const workerDefault = tree.decide("context", "message", "main", {
    context: { kind: "worker" },
  });
  assert.deepEqual(workerDefault.fields, []);

  tree.save("main", "后台任务规范", {
    phase: "context",
    on: "message",
    root: {
      type: "inject",
      providers: ["memory"],
      when: { path: "context.kind", op: "eq", value: "worker" },
      template: "后台任务先列出核对清单",
    },
  });
  let capturedExtra: string[] | undefined;
  let capturedMemory: unknown;
  core.runtime.run = async (request) => {
    capturedExtra = request.context.extra;
    capturedMemory = request.context.memory;
    await request.tools.result_submit.call({ summary: "已完成" });
    return "已完成";
  };
  const task = core.task("main", "核对配置", { auto: true });
  await core.background(task);
  assert.ok(capturedExtra?.includes("后台任务先列出核对清单"));
  assert.ok(Array.isArray(capturedMemory));
  assert.equal(s.need(task.id).status, "completed");
});

test("approvals skip inbox while feed, email and delegated chat replies deliver through event delivery", async (t) => {
  const { core } = fixture(t);
  const { s, tree } = core;
  const pending = core.approval("main", "mcp", "发送外部邮件", {
    name: "mail_send",
  });
  await core.poll();
  assert.ok(
    !s.all("inbox").some((row) => row.approval === pending.id),
    "approvals should stay out of the inbox",
  );

  // Feed and email events carry only a notice, so only the inbox reminder runs.
  for (const [kind, title] of [
    ["feed.new_item", "新文章"],
    ["email.message", "Alice · 你好"],
  ]) {
    await core.fire("main", {
      kind,
      id: `${kind}:1`,
      title,
      notice: { title, body: "摘要内容", sourceLabel: "来源" },
    });
    assert.ok(
      s.all("inbox").some((row) => row.title === title && row.body === "摘要内容"),
      `${kind} should reach the inbox`,
    );
  }
  assert.equal(s.messages("main").length, 0);
  assert.equal(s.all("run").length, 0);

  tree.toggle("event_reminder", false, tree.root().revision);
  await core.fire("main", {
    kind: "feed.new_item",
    id: "feed.new_item:2",
    title: "停用后",
    notice: { title: "停用后", body: "不应进入收件箱" },
  });
  assert.ok(!s.all("inbox").some((row) => row.title === "停用后"));
  tree.toggle("event_reminder", true, tree.root().revision);

  // Delegated child chat replies flow through default_notice -> event_reminder.
  core.runtime.run = async () => "子聊天分析结论";
  const child = core.conversations.new(
    { title: "子研究", forkFrom:{conversationId:"main"} },
    "agent",
  );
  core.conversations.send(
    child.id,
    { text: "请研究", clientMessageId: "c1" },
    "delegate",
  );
  await idle(core);
  await core.poll();
  assert.ok(
    s
      .all("inbox")
      .some((row) => row.conversationId === "main" && row.body === "子聊天分析结论"),
  );
});

test("one-file-per-node Git storage and tombstones keep deleted soft seed nodes absent across restart", async (t) => {
  const { core, home, restart } = fixture(t);
  assert.ok(existsSync(join(home, "tree", "manifest.json")));
  assert.ok(existsSync(join(home, "tree", "nodes", "event_reminder.json")));
  assert.ok(existsSync(join(home, "tree", "nodes", "plan_context.json")));

  core.tree.edit("plan_context", { op: "remove" }, core.tree.root().revision);
  assert.ok(!existsSync(join(home, "tree", "nodes", "plan_context.json")));
  const manifest = JSON.parse(
    readFileSync(join(home, "tree", "manifest.json"), "utf8"),
  );
  assert.ok(manifest.tombstones.includes("plan_context"));
  const latest = treeCommits(home, 0).commits[0];
  assert.equal(latest.operation, "delete");
  assert.equal(latest.id, "plan_context");
  assert.match(treeDiff(home, latest.sha).diff, /plan_context/);

  const next = await restart();
  assert.ok(
    ![...entries(next.tree.root())].some((entry) => entry.id === "plan_context"),
  );
});

test("AST auto-probe synthesizes minimal matching facts for built-in and custom nodes", (t) => {
  const { core } = fixture(t);
  core.tree.save("main", "报销提示", {
    on: "message.received",
    root: {
      type: "sequence",
      children: [
        { type: "condition", path: "event.text", op: "contains", value: "发票" },
        { type: "remind", template: "请保留发票" },
      ],
    },
  });
  const overview = core.tree.overview();
  const limits = thresholds.parse({});
  const model = indexTree(overview);

  for (const id of [
    "event_reminder",
    "task_report",
    "personal_context",
    "wake_context",
    "plan_context",
    "tree_evolution",
    "intention_request",
  ]) {
    const item = model.byId.get(id)!;
    const probe = deriveProbeForItem(model, item, limits, 1_800_000_000_000);
    const facts: Record<string, any> = {
      ...probe.facts,
      ...(probe.phase === "context"
        ? {
            context: { kind: probe.contextKind },
            conversation: {
              ...(probe.permission ? { permission: probe.permission } : {}),
              visibility: probe.shared ? "shared" : "private",
            },
          }
        : {}),
      event: {
        text: probe.text,
        title: probe.text,
        ...(probe.facts.event as object | undefined),
        kind: probe.on,
      },
      now: 1_800_000_000_000,
    };
    const decision = core.tree.decide(probe.phase, probe.on, "main", facts);
    assert.ok(
      decision.trace.some((step) => step.path === id && step.status === "success"),
      `Probe for ${id} should match: ${JSON.stringify({ probe, trace: decision.trace })}`,
    );
  }
  const customRemind = [...model.byId.values()].find(
    (item) => item.draft && item.type === "remind",
  )!;
  const customProbe = deriveProbeForItem(model, customRemind, limits);
  assert.equal(customProbe.text, "发票");
  assert.equal(customProbe.on, "message.received");
});
