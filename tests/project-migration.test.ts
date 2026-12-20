import { defaultProjectId } from "../packages/contracts/project.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/index.ts";
import { Suo } from "../packages/core/index.ts";
import { inspectDirectory } from "../packages/permissions/directories.ts";

test("existing project history, memory and reminders migrate once without a permanent project chat", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "suo-upgrade-"));
  const home = join(base, "home");
  const directory = join(base, "docs");
  mkdirSync(directory);
  const s = new Store(home);
  const project = s.put("project", {
    title: "notes",
    binding: "approved",
    projectChat: "resident",
    ownerChat: "main",
    workspaceKind: "local",
    ...inspectDirectory(directory),
  });
  s.patch("main", { projectId: project.id });
  s.put("chat", { title: "old", projectId: project.id }, "resident");
  s.add("resident", "assistant", "history");
  const rule = s.put("rule", {
    spec: {
      scope: { workspaceId: project.id },
      on: "message.received",
      root: { type: "nothing" },
    },
    origin: "owner",
  });
  const task = s.put("task", {
    chat: "main",
    status: "queued",
    relation: "project",
    targetChat: "resident",
    projectId: project.id,
  });
  const schedule = s.put("schedule", {
    chat: "resident",
    at: Date.now() + 5000,
    repeat: "once",
    status: "active",
    zone: "UTC",
  });
  const removed = Array.from({ length: 52 }, (_, index) =>
    s.put("schedule", {
      chat: "main",
      status: "cancelled",
      title: String(index),
      repeat: "once",
      at: Date.now() + 5000,
    }),
  );
  s.close();
  mkdirSync(join(home, "memory"));
  writeFileSync(
    join(home, "memory", "prior.md"),
    `---\nkey: "old"\nscope: "project"\nsource: "resident"\nupdated: 1234\nproject: "${project.id}"\n---\nexisting memory\n`,
  );
  const core = new Suo(home);
  t.after(async () => {
    await core.close();
    rmSync(base, { recursive: true, force: true });
  });
  assert.equal(core.s.need(project.id).kind, "project");
  assert.equal(core.s.need("main").projectId, defaultProjectId);
  assert.equal(core.s.need("resident").projectId, project.id);
  assert.equal(core.s.messages("resident")[0].text, "history");
  assert.equal(core.s.need(task.id).status, "needs_review");
  assert.ok(core.tree.visible(core.s.need(rule.id), "resident"));
  assert.equal(core.tree.visible(core.s.need(rule.id), "main"), false);
  assert.equal(core.s.need(schedule.id).start, schedule.at);
  assert.equal(
    core.memory.get("resident", `project:${project.id}:old`).title,
    "existing memory",
  );
  assert.equal(core.s.all("chat").length, 2);
  assert.equal(core.s.get(removed[1].id), undefined);
  assert.equal(core.s.need(removed[51].id).status, "deleted");
});

test("upgrading connected projects and the custom default directory preserves tasks, policies and memory across restarts", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "suo-project-upgrade-"));
  const home = join(base, "home");
  const custom = join(base, "默认目录");
  const directory = join(base, "项目目录");
  mkdirSync(custom);
  mkdirSync(directory);
  const s = new Store(home);
  s.put("migration", {}, "places_v1");
  const binding = "approved_default";
  s.patch("preferences", {
    workspaceBinding: binding,
    workspaceIdentity: inspectDirectory(custom).identity,
    values: {
      ...s.prefs(),
      "workspace.directory": custom,
      "workspace.quotaMB": "37",
    },
  });
  s.patch("main", { projectId: undefined });
  s.put("chat", { title: "随手记" }, "notes");
  const task = s.put("task", {
    chat: "notes",
    title: "写作",
    access: { workspace: "read" },
    binding,
    status: "pending_dispatch",
    permissionRevision: 0,
  });
  const project = s.put("place", {
    title: "资料",
    binding: "docs",
    workspaceKind: "folder",
    proactive: "learn",
    check: "test -f README.md",
    ...inspectDirectory(directory),
  });
  s.put("chat", { placeId: project.id, title: "核对" }, "verify");
  const rule = s.put("rule", {
    spec: {
      on: "place.changed",
      scope: { placeId: project.id },
      root: { type: "nothing" },
    },
    origin: "owner",
  });
  s.put("check", { placeId: project.id, outcome: "通过", status: "completed" });
  const grant = {
    ...inspectDirectory(directory),
    placeId: project.id,
    binding: "docs",
  };
  const snapshot = s.put("snapshot", {
    chat: "verify",
    placeId: project.id,
    grant,
    files: [],
  });
  s.close();
  mkdirSync(join(home, "memory"));
  const path = join(home, "memory", "docs.md");
  writeFileSync(
    path,
    `---\nid: "memo_docs"\nkey: "资料"\nscope: "place"\nplace: "${project.id}"\nsource_place: "${project.id}"\n---\nplace: 这行是正文\n`,
  );
  let core = new Suo(home);
  t.after(async () => {
    await core.close();
    rmSync(base, { recursive: true, force: true });
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      await core.close();
      core = new Suo(home);
    }
    const view = core.snapshot();
    assert.equal(view.projects.length, 2);
    const current = core.s.need(defaultProjectId, "project");
    assert.equal(current.directory, custom);
    assert.equal(current.quotaMB, 37);
    assert.equal(current.binding, binding);
    assert.equal(core.s.need("main").projectId, defaultProjectId);
    assert.equal(core.s.need("notes").projectId, defaultProjectId);
    assert.equal(core.s.need(task.id).projectId, defaultProjectId);
    assert.equal(core.s.need("verify").projectId, project.id);
    assert.equal(core.s.need(project.id).proactive, "learn");
    assert.equal(core.s.need(project.id).check, "test -f README.md");
    assert.equal(
      view.projects.find((p) => p.id === project.id)?.latestCheck.outcome,
      "通过",
    );
    assert.equal(view.snapshots[0].id, snapshot.id);
    assert.equal(core.s.need(rule.id).spec.on, "project.changed");
    assert.ok(core.tree.visible(core.s.need(rule.id), "verify"));
    assert.equal(core.tree.visible(core.s.need(rule.id), "notes"), false);
    assert.equal(
      core.memory.get("verify", "memo_docs").title,
      "place: 这行是正文",
    );
    assert.throws(() => core.memory.get("main", "memo_docs"));
  }
});

test("an old restored home keeps its quota, starts in its own directory and keeps unrelated approvals pending", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "suo-restored-upgrade-"));
  const s = new Store(home);
  s.patch("preferences", {
    values: {
      ...s.prefs(),
      "workspace.directory": "",
      "workspace.quotaMB": "55",
    },
  });
  const approval = s.put("approval", {
    chat: "main",
    type: "mcp",
    status: "pending",
    details: { name: "calendar" },
  });
  const operation = s.put("operation", {
    chat: "main",
    status: "waiting_approval",
  });
  const affected = s.put("approval", {
    chat: "main",
    type: "mcp",
    status: "pending",
    details: { placeId: "old", operationId: operation.id },
  });
  s.patch(operation.id, { approval: affected.id });
  s.close();
  const core = new Suo(home);
  t.after(async () => {
    await core.close();
    rmSync(home, { recursive: true, force: true });
  });
  const project = core.s.need(defaultProjectId);
  assert.equal(project.quotaMB, 55);
  assert.equal(project.directory, join(home, "workspace"));
  assert.equal(core.s.need(approval.id).status, "pending");
  assert.equal(core.s.need(affected.id).status, "expired");
  assert.equal(core.s.need(operation.id).status, "expired");
});
