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
import { defaultProject } from "../packages/permissions/defaultProject.ts";
import { projectWorkspace } from "../packages/permissions/projects.ts";
import {
  checkpoint,
  fileTracker,
  restore,
  rewindFiles,
} from "../packages/permissions/snapshots.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

function setup(context: TestContext) {
  const { core } = fixture(context);
  const store = core.s;
  const project = defaultProject(store);
  const grant = projectWorkspace(project)!;
  const source = uid();
  const track = fileTracker(store, "main", source, grant);
  const rewind = () =>
    store.tx(() => rewindFiles(store, "main", new Set([source])));
  const path = (name: string) => join(grant.directory, name);
  return { store, project, grant, source, track, rewind, path };
}

test("overlapping commands restore a shared deletion and successive writes once", (context) => {
  const { store, grant, source, track, rewind, path } = setup(context);
  const parallel = fileTracker(store, "main", source, grant);
  writeFileSync(path("removed"), "initial");
  const first = track()!;
  const second = parallel()!;
  rmSync(path("removed"));
  writeFileSync(path("new"), "draft");
  second();
  writeFileSync(path("new"), "final");
  first();
  rewind();
  assert.equal(readFileSync(path("removed"), "utf8"), "initial");
  assert.equal(existsSync(path("new")), false);
});

test("a targeted write during a command preserves the earliest version and protects later edits", (context) => {
  const { track, rewind, path } = setup(context);
  const note = path("note");
  writeFileSync(note, "initial");
  const command = track()!;
  writeFileSync(note, "intermediate");
  const write = track("note")!;
  writeFileSync(note, "final");
  write();
  writeFileSync(path("other"), "added");
  command();
  writeFileSync(note, "external");
  assert.throws(rewind, /another operation/);
  assert.equal(readFileSync(note, "utf8"), "external");
  assert.equal(readFileSync(path("other"), "utf8"), "added");
  writeFileSync(note, "final");
  rewind();
  assert.equal(readFileSync(note, "utf8"), "initial");
  assert.equal(existsSync(path("other")), false);
});

test("separate commands preserve external changes between commands", (context) => {
  const { track, rewind, path } = setup(context);
  const first = track()!;
  writeFileSync(path("note"), "draft");
  first();
  writeFileSync(path("note"), "external");
  const second = track()!;
  writeFileSync(path("note"), "final");
  second();
  assert.throws(rewind, /another operation/);
  assert.equal(readFileSync(path("note"), "utf8"), "final");
});

test("a failed write releases its baseline before the next command", (context) => {
  const { track, rewind, path } = setup(context);
  const write = track("note")!;
  writeFileSync(path("note"), "external");
  write(false);
  const command = track()!;
  writeFileSync(path("note"), "changed");
  command();
  rewind();
  assert.equal(readFileSync(path("note"), "utf8"), "external");
});

test("overlapping operations from distinct messages keep their own baselines", (context) => {
  const { store, grant, track, path, rewind } = setup(context);
  const note = path("note");
  writeFileSync(note, "initial");
  const first = track()!;
  writeFileSync(note, "first");
  const other = uid();
  const second = fileTracker(store, "main", other, grant)("note")!;
  first();
  writeFileSync(note, "second");
  second();
  assert.throws(rewind, /another operation/);
  rewindFiles(store, "main", new Set([other]));
  assert.equal(readFileSync(note, "utf8"), "first");
  rewind();
  assert.equal(readFileSync(note, "utf8"), "initial");
});

test("npm cache rotation stays outside chat rewind and project snapshots", (context) => {
  const { store, project, track, rewind, path } = setup(context);
  mkdirSync(path("nested/.npm/_logs"), { recursive: true });
  const log = path("nested/.npm/_logs/debug.log");
  writeFileSync(log, "initial");
  const snapshot = checkpoint(store, "main", project);
  const finish = track()!;
  writeFileSync(log, "rotated");
  writeFileSync(path("debug.log"), "tracked");
  finish();
  writeFileSync(log, "latest");
  rewind();
  assert.equal(existsSync(path("debug.log")), false);
  assert.equal(restore(store, snapshot).count, 0);
  assert.equal(readFileSync(log, "utf8"), "latest");
});

test("existing records skip duplicate cache deletions and still restore project files", (context) => {
  const { store, grant, source, track, rewind, path } = setup(context);
  writeFileSync(path("note"), "initial");
  const finish = track()!;
  rmSync(path("note"));
  finish();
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
  rewind();
  assert.equal(readFileSync(path("note"), "utf8"), "initial");
  assert.equal(existsSync(path(".npm")), false);
});

test("restoring an existing snapshot counts only restored project files", (context) => {
  const { store, project, path } = setup(context);
  writeFileSync(path("note"), "initial");
  const snapshot = checkpoint(store, "main", project);
  snapshot.files.push([".npm/_logs/old.log", snapshot.files[0][1]]);
  rmSync(path("note"));
  const result = restore(store, snapshot);
  assert.equal(result.count, 1);
  assert.equal(readFileSync(path("note"), "utf8"), "initial");
  assert.equal(existsSync(path(".npm")), false);
});
