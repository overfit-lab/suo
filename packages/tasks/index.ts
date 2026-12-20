import { executionChat } from "../context/projectScope.ts";
import { sourceAuthority } from "../permissions/authority.ts";
import { limits, selectModel } from "./limits.ts";
import { taskWorkspace, verifyWorkspace } from "../permissions/projects.ts";
import type { Workspace } from "../permissions/directories.ts";
import { finishTask } from "../events/outcomes.ts";

import { planWorkspace } from "../permissions/workspace.ts";
import type { Life } from "../core/life.ts";
import { taskAccess, type Item } from "../contracts/index.ts";
import { ensure, Problem, type Store } from "../storage/index.ts";
function requestedTaskAccess(opts: Record<string, unknown>) {
  const access = taskAccess.parse(opts.access ?? {});
  return {
    web: access.web,
    workspace:
      access.workspace ??
      (opts.directory !== undefined || opts.projectId !== undefined
        ? ("read" as const)
        : ("none" as const)),
  };
}
export function planTask(
  store: Store,
  chat: string,
  args: Record<string, any>,
) {
  const access = requestedTaskAccess(args);
  if (access.workspace === "none") {
    ensure(
      args.projectId === undefined && args.directory === undefined,
      "请指定目录访问权限",
    );
    return;
  }
  return planWorkspace(
    store,
    chat,
    access.workspace,
    args.goal || args.title,
    true,
    args.directory,
    args.projectId,
  );
}
export function task(
  this: Life,
  chat: string,
  title: string,
  opts: Record<string, any> = {},
  authorized?: Workspace,
  permissionRevision?: number,
  parent?: Item,
) {
  ensure(title.trim(), "请填写任务");
  const row = executionChat(this.s, chat);
  ensure(
    !parent ||
      (parent.chat === chat && parent.status === "running" && parent.depth < 8),
    "请检查父任务状态和委派深度",
  );
  ensure(
    !opts.workspace || ["new", "share"].includes(opts.workspace),
    "请选择有效的工作区",
  );
  const model = opts.model || parent?.model;
  const backend = selectModel(
    opts.backend || row.backend || this.s.prefs()["agent.default"],
    model,
  );
  const access = requestedTaskAccess(opts);
  const plan = authorized
    ? { grant: authorized }
    : planTask(this.s, chat, { ...opts, title });
  const workspace = plan && "grant" in plan ? plan.grant : undefined;
  const workspaceRequest = plan && "request" in plan ? plan.request : undefined;
  if (workspace?.ssh)
    ensure(opts.workspace !== "new", "SSH 目录请使用共享工作区");
  if (parent)
    ensure(
      access.workspace === "none" || !!workspace,
      "请先确认父任务的工作区",
      403,
    );
  const status = opts.auto ? "queued" : "pending_dispatch";
  const relation = opts.relation ?? "worker";
  ensure(["sub", "new", "worker"].includes(relation), "请选择有效的任务类型");
  const notify =
    opts.notify ??
    (relation === "sub"
      ? "on_all_done"
      : relation === "new"
        ? "none"
        : "on_done");
  const files = opts.files || [];
  for (const f of files)
    ensure(this.s.need(f, "file").chat === chat, "附件无权访问");
  return this.s.put("task", {
    chat,
    title,
    backend,
    status,
    goal: opts.goal || title,
    model,
    workspace: opts.workspace ?? "share",
    ...limits(opts.budget, parent),
    inheritedCopy: workspace?.copy ? workspace : undefined,
    access,
    workspaceRequest,
    permissionRevision:
      workspace || workspaceRequest
        ? (permissionRevision ?? row.agentRevision ?? 0)
        : undefined,
    projectId:
      workspace?.projectId ?? (opts.delegated ? row.projectId : undefined),
    binding:
      workspace?.binding ??
      (opts.delegated && row.projectId
        ? this.s.need(row.projectId, "project").binding
        : undefined),
    temporaryWorkspace: workspace && !workspace.binding ? workspace : undefined,
    files,
    progress: "",
    attempt: 0,
    relation,

    due: opts.due || null,
    notify,
    batchId: notify === "on_all_done" ? opts.batchId : undefined,
    topic: Object.hasOwn(opts, "topic") ? opts.topic : row.focus,
    source: parent?.source ?? opts.source,
    authority: parent?.authority ?? sourceAuthority(this.s, chat, opts.source),
  });
}
export function controlTask(
  this: Life,
  id: string,
  op: string,
  patch: any = {},
): Item {
  const old = this.s.need(id, "task");
  ensure(
    patch.expectedRevision === undefined ||
      patch.expectedRevision === old.revision,
    "任务已变化，请刷新",
    409,
  );
  const changes: Record<string, any> = {};
  if (op === "send") {
    const note = patch.note?.trim();
    ensure(note && note.length <= 16000, "请填写补充要求，最多 16000 字");
    if (old.status === "waiting_input")
      return controlTask.call(this, id, "retry", {
        note,
        expectedRevision: old.revision,
      });
    ensure(
      ["queued", "running"].includes(old.status),
      "请选择执行中或等待补充的任务",
      409,
    );
    ensure(
      !old.temporaryWorkspace && !old.workspaceRequest,
      "请在任务授权范围确定后重新交办",
      403,
    );
    const next = this.s.patch(id, {
      goal: `${old.goal}\n\n补充要求：${note}`,
    });
    if (old.status === "running") {
      this.steering.get(old.runId)?.(note, () => {
        const current = this.s.need(id, "task");
        if (current.status === "running" && current.runId === old.runId)
          this.s.patch(id, {
            receivedLength: Math.max(current.receivedLength, next.goal.length),
            submission: null,
            question: null,
          });
      });
    }
    return next;
  }
  if (
    ["start", "resume", "retry"].includes(op) &&
    old.access.workspace !== "none" &&
    !old.workspaceRequest
  ) {
    const grant = taskWorkspace(this.s, old);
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
    for (const child of this.s.all("task", old.chat))
      if (
        child.parentTask === id &&
        ["queued", "running", "waiting_input", "pending_dispatch"].includes(
          child.status,
        )
      )
        this.controlTask(child.id, "cancel");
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
    if (patch.relation) {
      ensure(
        ["worker", "new", "sub"].includes(patch.relation),
        "请选择有效的任务类型",
      );
      changes.relation = patch.relation;
    }
    if (patch.note)
      changes.goal = [old.goal, old.question, patch.note]
        .filter(Boolean)
        .join("\n");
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
