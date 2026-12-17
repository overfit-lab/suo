import {
  boundProject,
  verifyWorkspace,
  type Workspace,
} from "../permissions/projects.ts";
import { finishTask } from "../events/outcomes.ts";
import type { Life } from "../core/life.ts";
import { taskAccess } from "../contracts/index.ts";
import { ensure, Problem } from "../storage/index.ts";
export function requestedTaskAccess(opts: Record<string, unknown>) {
  const access = taskAccess.parse(opts.access ?? {});
  return {
    web: access.web,
    workspace:
      access.workspace ??
      (opts.directory ? ("read" as const) : ("none" as const)),
  };
}
export function task(
  this: Life,
  chat: string,
  title: string,
  opts: Record<string, any> = {},
  authorized?: Workspace,
  permissionRevision?: number,
) {
  ensure(title.trim(), "请填写任务");
  const row = this.s.need(chat, "chat");
  const backend =
    opts.backend || row.backend || this.s.prefs()["agent.default"];
  const access = requestedTaskAccess(opts);
  const workspace =
    access.workspace === "none"
      ? undefined
      : (authorized ?? boundProject(this.s, chat));
  ensure(
    access.workspace === "none" || workspace,
    "请选择已授权的项目目录",
    403,
  );
  if (workspace) verifyWorkspace(this.s, chat, workspace);
  const status = opts.auto ? "queued" : "pending_dispatch";
  const files = opts.files || [];
  for (const f of files)
    ensure(this.s.need(f, "file").chat === chat, "附件无权访问");
  return this.s.put("task", {
    chat,
    title,
    backend,
    status,
    goal: opts.goal || title,
    access,
    permissionRevision: workspace
      ? (permissionRevision ?? row.agentRevision ?? 0)
      : undefined,
    binding: workspace?.binding,
    temporaryWorkspace: workspace && !workspace.binding ? workspace : undefined,
    files,
    progress: "",
    attempt: 0,
    relation: opts.relation || "worker",
    due: opts.due || null,
    notify: opts.notify || "on_done",
    batchId: opts.batchId,
    topic: Object.hasOwn(opts, "topic") ? opts.topic : row.focus,
    source: opts.source,
  });
}
export function controlTask(
  this: Life,
  id: string,
  op: string,
  patch: any = {},
) {
  const old = this.s.need(id, "task");
  ensure(
    patch.expectedRevision === undefined ||
      patch.expectedRevision === old.revision,
    "任务已变化，请刷新",
    409,
  );
  const changes: Record<string, any> = {};
  if (
    ["start", "resume", "retry"].includes(op) &&
    old.access.workspace !== "none"
  ) {
    const grant = old.temporaryWorkspace || boundProject(this.s, old.chat);
    ensure(
      grant && grant.binding === old.binding,
      "目录授权已失效，请重新交办任务",
      403,
    );
    verifyWorkspace(this.s, old.chat, grant);
    if (old.temporaryWorkspace)
      ensure(
        !patch.note && (!patch.backend || patch.backend === old.backend),
        "变更任务后请重新申请目录权限",
        403,
      );
  }
  if (op === "cancel") {
    ensure(
      !["completed", "cancelled", "needs_review"].includes(old.status),
      "当前状态无法直接取消",
    );
    this.active.get(id)?.abort();
    changes.status = "cancelled";
  } else if (op === "complete") {
    ensure(
      ["pending_dispatch", "waiting_input", "needs_review"].includes(
        old.status,
      ),
      "请先核对任务",
    );
    changes.status = "completed";
    changes.result = "用户确认完成";
  } else if (op === "resume") {
    ensure(
      old.status === "needs_review" && patch.confirmed === true,
      "请先核对已执行的操作",
    );
    changes.status = "queued";
    changes.error = "";
  } else if (op === "retry" || op === "start") {
    ensure(
      ["failed", "blocked", "pending_dispatch", "waiting_input"].includes(
        old.status,
      ),
      "当前状态不允许派遣",
    );
    changes.status = "queued";
    changes.error = "";
    if (patch.backend) changes.backend = patch.backend;
    if (patch.files) {
      ensure(
        Array.isArray(patch.files) && patch.files.length <= 12,
        "附件数量无效",
      );
      for (const file of patch.files)
        ensure(this.s.need(file, "file").chat === old.chat, "附件不属于此任务");
      changes.files = patch.files;
    }
    if (patch.relation) changes.relation = patch.relation;
    if (patch.note) changes.goal = old.goal + "\n" + patch.note;
  } else if (op === "progress") {
    ensure(old.status === "running", "任务已结束");
    changes.progress = patch.progress;
    changes.checkpoint = {
      completed: patch.progress,
      next: patch.next,
      runId: old.runId,
      at: Date.now(),
    };
  } else throw new Problem("无效任务操作");
  if (op === "complete" || op === "cancel")
    return finishTask(this.s, id, changes.status, changes);
  return this.s.patch(id, changes, patch.expectedRevision);
}
