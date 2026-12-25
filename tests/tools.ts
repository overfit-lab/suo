import {
  registry as createRegistry,
  type Tools as TestTools,
  type ToolScope as BaseToolScope,
} from "../packages/tools/index.ts";
import { primaryRunContext } from "../packages/tasks/context.ts";
import type { Suo } from "../packages/core/index.ts";
import type { Item } from "../packages/contracts/index.ts";
import type { RunContext } from "../packages/contracts/run.ts";
import {
  defaultPermission,
  type PermissionMode,
} from "../packages/contracts/permissions.ts";
import {
  evaluatePolicy,
  projectAt,
  shellIntent,
  verdictFor,
} from "../packages/policy/engine.ts";
import type { Effect } from "../packages/policy/effects.ts";
import { Problem, type Store } from "../packages/storage/index.ts";
import { Workspaces } from "../packages/workspaces/index.ts";
import { defaultProjectId } from "../packages/contracts/project.ts";
import { Subagents } from "../packages/tasks/subagents.ts";

export type ToolScope = BaseToolScope & { worker?: Item };


export function commandDecision(
  store: Store,
  directory: string,
  command: string,
  mode: PermissionMode = "auto",
) {
  const intent = shellIntent(command, directory);
  const project = projectAt(store, undefined, directory);
  const run: RunContext = {
    runId: "test",
    role: "primary",
    projectId: project?.id ?? null,
    workspace: {
      id: "test",
      kind: "shared",
      root: directory,
      identity: project?.identity ?? "",
      binding: project?.binding ?? "",
      projectId: project?.id ?? null,
      isolated: false,
      owner: { type: "project", id: project?.id ?? defaultProjectId },
    },
    authority: "owner",
    mode,
    capability: {
      workspace: "shell",
      web: true,
      mcp: [],
      spawnSubagents: true,
      openConversations: true,
      createTasks: true,
      writeIdentity: true,
    },
    shared: false,
  };
  return {
    intent,
    decision: evaluatePolicy(store, run, {
      tool: "bash",
      verb: "exec",
      effect: intent.effect,
      targets: intent.targets,
      directory,
    }),
  };
}

export function commandEffect(
  store: Store,
  directory: string,
  command: string,
): Effect {
  const { intent, decision } = commandDecision(store, directory, command, "full");
  if (decision.verdict === "deny") throw new Problem(decision.message, 403);
  return intent.effect;
}

export function verdict(mode: string, effect: Effect) {
  return verdictFor(mode, effect);
}

export function currentWorkspace(store: Store, conversationId: string) {
  const conversation = store.need(conversationId, "conversation");
  return new Workspaces(store).require(String(conversation.workspaceId));
}

export function workspaceContext(
  store: Store,
  workspace: ReturnType<typeof currentWorkspace>,
) {
  return new Workspaces(store).context(workspace);
}

export function runContext(
  core: Suo,
  conversationId = "main",
  runId: string,
  task?: Item,
): RunContext {
  if (task?.kind === "run") {
    const workspace = task.workspaceId
      ? core.workspaces.get(String(task.workspaceId))
      : undefined;
    return {
      runId: task.id,
      role: task.role ?? "subagent",
      conversationId: task.conversationId ?? conversationId,
      taskId: task.taskId ?? undefined,
      parentRunId: task.parentRunId ?? undefined,
      projectId: task.projectId ?? null,
      workspace,
      authority: task.authority ?? "owner",
      mode: task.mode ?? defaultPermission,
      capability: task.capability,
      shared: !!task.shared,
      source: task.source ?? "delegate",
    };
  }
  if (task) {
    const conversation = core.s.need(conversationId, "conversation");
    const workspace = task.workspaceId
      ? core.workspaces.get(String(task.workspaceId))
      : undefined;
    return {
      runId,
      role: "worker",
      conversationId,
      taskId: task.id,
      attemptId: task.attemptId ?? undefined,
      projectId: task.projectId ?? null,
      workspace,
      authority: task.authority ?? "owner",
      mode: task.mode ?? conversation.permission ?? defaultPermission,
      capability: task.capability,
      shared: conversation.visibility === "shared",
      source: task.source ?? "web",
    };
  }
  const stored = core.s.get(runId);
  const messageId =
    stored?.kind === "run" && typeof stored.messageId === "string"
      ? stored.messageId
      : undefined;
  const message = messageId ? core.s.msg(messageId) : undefined;
  return primaryRunContext(core, conversationId, {
    runId,
    source: message?.source ?? "web",
    ...(message ? { message } : {}),
  });
}

export function registry(
  core: Suo,
  conversationId: string,
  runId: string,
  signal: AbortSignal,
  scope: ToolScope = {},
): TestTools {
  const worker = scope.worker ?? scope.task;
  const resolved = worker ? core.s.get(worker.id) ?? worker : undefined;
  const task = resolved?.kind === "task" ? resolved : undefined;
  const run = runContext(core, conversationId, runId, resolved);
  const conversation = core.s.need(conversationId, "conversation");
  const subagents =
    scope.subagents ??
    new Subagents(core, run, {
      depth: Number(worker?.depth ?? 0),
      task,
      modelCarrier: {
        backend: worker?.backend ?? conversation.backend,
        model: worker?.model ?? conversation.model,
        effort: worker?.effort ?? conversation.effort,
      },
    });
  if (!scope.subagents) {
    const ensureParent = () => {
      if (core.s.get(runId)) return;
      core.s.put(
        "run",
        {
          role: "primary",
          conversationId,
          messageId: null,
          title: "test",
          goal: "",
          status: "running",
          authority: run.authority,
          mode: run.mode,
          capability: run.capability,
          workspaceId: run.workspace?.id,
          projectId: run.projectId,
          source: run.source ?? "web",
          closed: false,
        },
        runId,
      );
    };
    const start = subagents.start.bind(subagents);
    subagents.start = (request) => {
      ensureParent();
      return start(request);
    };
    const send = subagents.send.bind(subagents);
    subagents.send = (id, text) => {
      ensureParent();
      return send(id, text);
    };
  }
  return createRegistry(core, run, signal, {
    ...scope,
    subagents,
    ...(task ? { task } : {}),
  }) as TestTools;
}
