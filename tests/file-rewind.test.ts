import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { defaultProject, projectWorkspace } from "../packages/projects/index.ts";
import {
  checkpoint,
  fileTracker,
  restore,
  rewindFiles,
} from "../packages/workspaces/snapshots.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

function setup(context: TestContext) {
  const { core } = fixture(context);
  const store = core.s;
  const project = defaultProject(store);
  const grant = projectWorkspace(store, project)!;
  const source = uid();
  const track = fileTracker(store, "main", source, grant);
  const rewind = () => rewindFiles(store, "main", new Set([source]));
  const path = (name: string) => join(grant.root, name);
  return { store, project, grant, source, track, rewind, path };
}

test("overlapping commands restore a shared deletion and successive writes once", async (context) => {
  const { store, grant, source, track, rewind, path } = setup(context);
  const parallel = fileTracker(store, "main", source, grant);
  writeFileSync(path("removed"), "initial");
  const first = (await track())!;
  const second = (await parallel())!;
  rmSync(path("removed"));
  writeFileSync(path("new"), "draft");
  await second();
  writeFileSync(path("new"), "final");
  await first();
  await rewind();
  assert.equal(readFileSync(path("removed"), "utf8"), "initial");
  assert.equal(existsSync(path("new")), false);
});

test("a targeted write during a command preserves the earliest version and protects later edits", async (context) => {
  const { track, rewind, path } = setup(context);
  const note = path("note");
  writeFileSync(note, "initial");
  const command = (await track())!;
  writeFileSync(note, "intermediate");
  const write = (await track("note"))!;
  writeFileSync(note, "final");
  await write();
  writeFileSync(path("other"), "added");
  await command();
  writeFileSync(note, "external");
  await assert.rejects(rewind, /another operation/);
  assert.equal(readFileSync(note, "utf8"), "external");
  assert.equal(readFileSync(path("other"), "utf8"), "added");
  writeFileSync(note, "final");
  await rewind();
  assert.equal(readFileSync(note, "utf8"), "initial");
  assert.equal(existsSync(path("other")), false);
});

test("separate commands preserve external changes between commands", async (context) => {
  const { track, rewind, path } = setup(context);
  const first = (await track())!;
  writeFileSync(path("note"), "draft");
  await first();
  writeFileSync(path("note"), "external");
  const second = (await track())!;
  writeFileSync(path("note"), "final");
  await second();
  await assert.rejects(rewind, /another operation/);
  assert.equal(readFileSync(path("note"), "utf8"), "final");
});

test("a failed write releases its baseline before the next command", async (context) => {
  const { track, rewind, path } = setup(context);
  const write = (await track("note"))!;
  writeFileSync(path("note"), "external");
  await write(false);
  const command = (await track())!;
  writeFileSync(path("note"), "changed");
  await command();
  await rewind();
  assert.equal(readFileSync(path("note"), "utf8"), "external");
});

test("overlapping operations from distinct messages keep their own baselines", async (context) => {
  const { store, grant, track, path, rewind } = setup(context);
  const note = path("note");
  writeFileSync(note, "initial");
  const first = (await track())!;
  writeFileSync(note, "first");
  const other = uid();
  const second = (await fileTracker(store, "main", other, grant)("note"))!;
  await first();
  writeFileSync(note, "second");
  await second();
  await assert.rejects(rewind, /another operation/);
  await rewindFiles(store, "main", new Set([other]));
  assert.equal(readFileSync(note, "utf8"), "first");
  await rewind();
  assert.equal(readFileSync(note, "utf8"), "initial");
});

test("npm cache rotation stays outside chat rewind and project snapshots", async (context) => {
  const { store, project, track, rewind, path } = setup(context);
  mkdirSync(path("nested/.npm/_logs"), { recursive: true });
  const log = path("nested/.npm/_logs/debug.log");
  writeFileSync(log, "initial");
  const snapshot = await checkpoint(store, "main", project);
  const finish = (await track())!;
  writeFileSync(log, "rotated");
  writeFileSync(path("debug.log"), "tracked");
  await finish();
  writeFileSync(log, "latest");
  await rewind();
  assert.equal(existsSync(path("debug.log")), false);
  assert.equal((await restore(store, snapshot)).count, 0);
  assert.equal(readFileSync(log, "utf8"), "latest");
});

test("existing records skip duplicate cache deletions and still restore project files", async (context) => {
  const { store, grant, source, track, rewind, path } = setup(context);
  writeFileSync(path("note"), "initial");
  const finish = (await track())!;
  rmSync(path("note"));
  await finish();
  const [record] = store.all("fileChange", "main");
  const removed = { ...record.changes[0], path: ".npm/_logs/old.log" };
  store.patch(record.id, { changes: [removed, ...record.changes] });
  store.put("fileChange", {
    chat: "main",
    grant,
    source,
    order: record.order + 1,
    changes: [removed],
  });
  await rewind();
  assert.equal(readFileSync(path("note"), "utf8"), "initial");
  assert.equal(existsSync(path(".npm")), false);
});

test("restoring an existing snapshot counts only restored project files", async (context) => {
  const { store, project, path } = setup(context);
  mkdirSync(path(".npm/_logs"), { recursive: true });
  writeFileSync(path(".npm/_logs/old.log"), "cache");
  writeFileSync(path("note"), "initial");
  const snapshot = await checkpoint(store, "main", project);
  writeFileSync(path(".npm/_logs/old.log"), "updated-cache");
  rmSync(path("note"));
  const result = await restore(store, snapshot);
  assert.equal(result.count, 1);
  assert.equal(readFileSync(path("note"), "utf8"), "initial");
  assert.equal(readFileSync(path(".npm/_logs/old.log"), "utf8"), "updated-cache");
});

test("Shadow Git tracks and rewinds large files without storing file contents in SQLite", async (context) => {
  const { store, project, track, rewind, path } = setup(context);
  const large = Buffer.alloc(10 * 1024 * 1024, 65);
  writeFileSync(path("large.bin"), large);
  const snapshot = await checkpoint(store, "main", project);
  assert.ok(typeof snapshot.tree === "string" && snapshot.tree.length === 40);

  const finish = (await track())!;
  rmSync(path("large.bin"));
  await finish();
  assert.equal(existsSync(path("large.bin")), false);

  const [record] = store.all("fileChange", "main");
  assert.ok(JSON.stringify(record).length < 4096);

  await rewind();
  assert.equal(readFileSync(path("large.bin")).length, large.length);
  assert.equal((await restore(store, snapshot)).count, 0);
});

test("file tracking falls back to disabled when git is unavailable", async (context) => {
  const prev = process.env.SUO_GIT_BIN;
  process.env.SUO_GIT_BIN = "/nonexistent/suo-no-git";
  context.after(() => {
    if (prev === undefined) delete process.env.SUO_GIT_BIN;
    else process.env.SUO_GIT_BIN = prev;
  });
  const { store, project, track, rewind, path } = setup(context);
  const finish = await track();
  assert.equal(finish, undefined);
  writeFileSync(path("note"), "kept");
  await rewind();
  assert.equal(readFileSync(path("note"), "utf8"), "kept");
  await assert.rejects(() => checkpoint(store, "main", project), /Git is required/i);
});
