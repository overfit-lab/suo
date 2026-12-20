import { expireApproval } from "../permissions/expire.ts";
import { learningStateId } from "../learning/identity.ts";
import { memoryId, memoryMetadata, writeMemoryFile } from "../memory/files.ts";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultProjectId,
  defaultProjectFields,
} from "../contracts/project.ts";
import { trimDeleted } from "../scheduler/entries.ts";
import type { Store } from "./index.ts";

// Metadata only. Keep user prose, filenames and memo IDs intact, including archives.
function migrateMemory(home: string) {
  const memory = join(home, "memory");
  if (!lstatSync(memory, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const dir of [memory, join(memory, "archive")]) {
    if (!existsSync(dir) || !lstatSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (!name.endsWith(".md") || !lstatSync(path).isFile()) continue;
      const text = readFileSync(path, "utf8");
      const next = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, (head) => {
        const meta = memoryMetadata(head);
        if (meta.scope === "place" && meta.key && meta.place && !meta.id) {
          const id = memoryId(`place:${meta.place}:${meta.key}`);
          head = head.replace(
            /^---\r?\n/,
            (prefix) => `${prefix}id: "${id}"\n`,
          );
        }
        return head
          .replace(/^(source_)?place:/gm, "$1project:")
          .replace(/^scope:\s*"?place"?\r?$/m, 'scope: "project"');
      });
      if (next !== text) writeMemoryFile(path, next);
    }
  }
}

type RecordData = Record<string, any>;
function projectReference(row?: RecordData) {
  if (!row) return;
  if (row.placeId !== undefined) {
    row.projectId = row.placeId;
    delete row.placeId;
  }
  if (row.isDefault) {
    row.projectId = defaultProjectId;
    delete row.isDefault;
  }
}
function workspace(grant?: RecordData) {
  if (!grant) return;
  projectReference(grant);
  if (grant.copy) workspace(grant.copy.source);
}
function event(row?: RecordData) {
  if (!row) return;
  projectReference(row);
  if (row.workspaceId) {
    row.projectId = row.workspaceId;
    delete row.workspaceId;
  }
  if (row.kind === "place.changed") row.kind = "project.changed";
  if (row.source === "place") row.source = "project";
}
function tree(node?: RecordData) {
  if (!node) return;
  if (node.on === "place.changed") node.on = "project.changed";
  for (const field of ["path", "ref"])
    if (typeof node[field] === "string")
      node[field] = node[field]
        .replace(/^placeCanFollow$/, "projectCanFollow")
        .replace(/^(chat|event|action)\.placeId$/, "$1.projectId");
  for (const key of ["when", "requires", "not", "root"]) tree(node[key]);
  for (const key of ["children", "all", "any"])
    if (Array.isArray(node[key])) node[key].forEach(tree);
}
function convert(row: RecordData, homeBinding?: string) {
  projectReference(row);
  if (row.kind === "project" || row.kind === "place") {
    row.kind = "project";
    row.projectKind = row.projectKind ?? row.workspaceKind ?? "folder";
    if (row.projectKind === "local") row.projectKind = "folder";
    row.proactive ??= "off";
    delete row.workspaceKind;
    delete row.projectChat;
    delete row.ownerChat;
  }
  if (row.kind === "chat" && (row.id === "main" || !row.projectId))
    row.projectId = defaultProjectId;
  if (row.kind === "task") {
    if (row.relation === "project") {
      row.relation = "worker";
      delete row.targetRevision;
      if (!["completed", "cancelled"].includes(row.status)) {
        row.status = "needs_review";
        delete row.targetChat;
      }
    }
    if (homeBinding && row.binding === homeBinding)
      row.projectId = defaultProjectId;
  }
  for (const grant of [
    row.grant,
    row.copy?.source,
    row.inheritedCopy,
    row.temporaryWorkspace,
    row.workspaceGrant,
    row.workspaceRequest,
  ])
    workspace(grant);
  if (row.kind === "approval") {
    projectReference(row.details);
    projectReference(row.details?.workspace);
  }
  for (const obj of [row.spec?.scope, row.event, row.facts?.event]) event(obj);
  projectReference(row.facts?.chat);
  projectReference(row.facts?.action);
  if (row.facts?.chat) row.facts.chat.projectId ??= defaultProjectId;
  if (row.facts?.placeCanFollow !== undefined) {
    row.facts.projectCanFollow = row.facts.placeCanFollow;
    delete row.facts.placeCanFollow;
  }
  if (row.workspaceRequest && !row.workspaceRequest.projectId)
    row.workspaceRequest.projectId = defaultProjectId;
  if (row.kind === "decision" && row.title === "place.changed")
    row.title = "project.changed";
  if (row.kind === "rule" || row.kind === "ruleVersion") tree(row.spec);
  if (row.kind === "treeSettings") tree(row.root);
  if (row.scope === "place") row.scope = "project";
  if (row.place) {
    row.project = row.place;
    delete row.place;
  }
  if (row.kind === "learningState") row.project ??= defaultProjectId;
  if (row.kind === "schedule" && row.start === undefined) {
    row.start = row.at;
    row.by = "owner";
    row.note ??= "";
    if (row.duration) row.until = row.at + row.duration * 60000;
    if (row.status === "done") row.doneThrough = row.at;
    if (row.status === "cancelled") {
      row.status = "deleted";
      row.previousStatus = "active";
    }
  }
}

export function migrateProjects(s: Store) {
  if (s.get("projects_v2")) return;
  migrateMemory(s.home);
  s.tx(() => {
    const prefs = s.need("preferences");
    const directory = prefs.values["workspace.directory"];
    const binding = prefs.workspaceBinding;
    const quota = prefs.values["workspace.quotaMB"];
    const location =
      directory && binding && prefs.workspaceIdentity
        ? { directory, identity: prefs.workspaceIdentity, binding }
        : undefined;
    if (location || quota !== undefined) {
      s.put(
        "project",
        {
          ...defaultProjectFields,
          ...location,
          quotaMB: Number(quota ?? defaultProjectFields.quotaMB),
        },
        defaultProjectId,
      );
    }
    const write = s.db.prepare("UPDATE items SET kind=?,payload=? WHERE id=?");
    delete prefs.workspaceBinding;
    delete prefs.workspaceIdentity;
    delete prefs.values["workspace.directory"];
    delete prefs.values["workspace.quotaMB"];
    write.run(prefs.kind, JSON.stringify(prefs), prefs.id);
    const rows = s.db.prepare(
      `SELECT payload FROM items WHERE kind IN ('place','project','chat','task','approval','schedule','learningState','rule','ruleVersion','treeSettings','decision','delivery','snapshot','fileChange','check','norm') OR payload LIKE '%"placeId"%' OR payload LIKE '%"workspaceId"%'`,
    );
    const changedApprovals: string[] = [];
    for (const { payload } of rows.iterate()) {
      const row = JSON.parse(String(payload));
      const pending = row.kind === "approval" && row.status === "pending";
      const details = pending ? JSON.stringify(row.details) : undefined;
      convert(row, binding);
      if (pending && details !== JSON.stringify(row.details))
        changedApprovals.push(row.id);
      if (row.kind === "check" && row.projectId)
        row.binding ??= s.get(row.projectId)?.binding;
      const next = JSON.stringify(row);
      if (next !== payload) write.run(row.kind, next, row.id);
    }
    for (const id of changedApprovals)
      expireApproval(s, s.need(id, "approval"));
    const rekey = s.db.prepare("UPDATE items SET id=?,payload=? WHERE id=?");
    for (const state of s.all("learningState")) {
      const id = learningStateId(state.chat, state.project, state.scope);
      if (id !== state.id)
        rekey.run(id, JSON.stringify({ ...state, id }), state.id);
    }
    const deleted = s.byStatus("schedule", "deleted");
    deleted.forEach((row, index) => {
      if (row.removedOrder === undefined)
        write.run(
          row.kind,
          JSON.stringify({ ...row, removedOrder: index - deleted.length }),
          row.id,
        );
    });
    trimDeleted(s);
    if (s.get("places_v1")) s.del("places_v1");
    s.put("migration", {}, "projects_v2");
  });
}
