import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { digest, ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { effectTitles, type Effect } from "./effects.ts";
import { projectAt } from "./engine.ts";
import type { ActionIntent } from "../contracts/run.ts";
import { containsPath } from "../workspaces/paths.ts";

function reusable(effect: Effect) {
  return (
    Object.hasOwn(effectTitles, effect) &&
    effect !== "credentials" &&
    effect !== "login"
  );
}

function signature(
  s: Store,
  project: Item,
  effect: Effect,
  approval: string,
  conversationId?: string,
) {
  const key = join(s.home, "owner.key");
  if (!existsSync(key))
    writeFileSync(key, randomBytes(32), { mode: 0o600, flag: "wx" });
  return createHmac("sha256", readFileSync(key))
    .update(
      JSON.stringify([
        "allow",
        project.id,
        project.binding,
        effect,
        approval,
        ...sessionScope(conversationId),
      ]),
    )
    .digest("hex");
}

function sessionScope(conversationId?: string) {
  return conversationId ? [conversationId] : [];
}

function normId(id: string, effect: Effect, conversationId?: string) {
  return "norm_" + digest([id, effect, ...sessionScope(conversationId)]);
}

export function allowed(
  s: Store,
  project: Item,
  effect: Effect,
  conversationId?: string,
) {
  if (!reusable(effect)) return false;
  const norm = s.get(normId(project.id, effect, conversationId));
  return !!(
    project.binding &&
    norm &&
    norm.signature ===
      signature(s, project, effect, norm.approval, conversationId)
  );
}

export function sign(s: Store, approval: Item, scope: "session" | "project") {
  const { projectId, binding, effect, authority, persistent } =
    approval.details;
  const conversationId =
    scope === "session" ? approval.conversationId : undefined;
  ensure(
    approval.type === "native" &&
      persistent &&
      (scope === "project" || !!conversationId) &&
      authority !== "other" &&
      reusable(effect),
    "Choose an operation that can be persistently authorized",
    403,
  );
  const project = s.need(projectId, "project");
  ensure(
    project.binding && project.binding === binding,
    "Project authorization changed",
    409,
  );
  s.put(
    "norm",
    {
      projectId,
      conversationId,
      binding,
      effect,
      approval: approval.id,
      by: "owner",
      signature: signature(s, project, effect, approval.id, conversationId),
    },
    normId(projectId, effect, conversationId),
  );
}

export function visibleNorms(s: Store) {
  return s.all("norm").flatMap((norm) => {
    const project = s.get(norm.projectId);
    return project && allowed(s, project, norm.effect, norm.conversationId)
      ? [
          {
            id: norm.id,
            projectId: norm.projectId,
            conversationId: norm.conversationId,
            title: effectTitles[norm.effect as Effect],
          },
        ]
      : [];
  });
}

export function actionScope(
  s: Store,
  details: Record<string, unknown>,
  intent: ActionIntent,
  authority: string,
) {
  const { effect, targets, programs } = intent;
  const directory = programs
    ? intent.directory
    : typeof details.directory === "string"
      ? details.directory
      : undefined;
  const namespace = intent.namespace;
  const project = directory ? projectAt(s, namespace, directory) : undefined;
  const taskId =
    typeof details.taskId === "string" ? details.taskId : undefined;
  const task = taskId ? s.get(taskId) : undefined;
  const owner = task?.projectId ? s.get(String(task.projectId)) : project;
  ensure(
    authority !== "other" ||
      !["open_conversation", "delegate", "review", "create_task"].includes(
        String(details.name),
      ),
    "Ask the owner to start tasks",
    403,
  );
  if (!owner?.binding || !effect || !directory || owner.directory !== directory)
    return { authority };
  let program: "ask" | "allow" | undefined;
  if (programs) {
    const levels = programs.map(
      (name) =>
        owner.programs?.find((rule: { glob: string }) =>
          matchesGlob(name, rule.glob),
        )?.level,
    );
    ensure(
      !levels.includes("deny"),
      "This program is disabled for the project",
      403,
    );
    if (levels.includes("ask")) program = "ask";
    else if (
      levels.length &&
      levels.every((level) => level === "allow") &&
      ["read", "change"].includes(effect)
    )
      program = "allow";
  }
  const inScope =
    authority !== "other" &&
    reusable(effect) &&
    !intent.external &&
    !intent.confirm &&
    program !== "ask" &&
    targets.every(
      (target) =>
        target.kind === "path" &&
        containsPath(directory, target.value, namespace),
    );
  const persistent =
    inScope &&
    targets.every(
      (target) => target.effect === effect || target.effect === "read",
    );
  return {
    authority,
    projectId: owner.id,
    binding: owner.binding,
    inScope,
    persistent,
    program,
    effectTitle: effectTitles[effect],
  };
}
