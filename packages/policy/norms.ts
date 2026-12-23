import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { digest, ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { effectTitles, type Effect } from "./effects.ts";
import { projectAt } from "./engine.ts";
import { commandTargets } from "./command.ts";
import { containsPath, canonical } from "../workspaces/paths.ts";

function signature(s: Store, project: Item, effect: Effect, approval: string) {
  const key = join(s.home, "owner.key");
  if (!existsSync(key))
    writeFileSync(key, randomBytes(32), { mode: 0o600, flag: "wx" });
  return createHmac("sha256", readFileSync(key))
    .update(JSON.stringify(["allow", project.id, project.binding, effect, approval]))
    .digest("hex");
}

function normId(id: string, effect: Effect) {
  return "norm_" + digest([id, effect]);
}

export function allowed(s: Store, project: Item, effect: Effect) {
  const norm = s.get(normId(project.id, effect));
  return !!(
    project.binding &&
    norm &&
    norm.signature === signature(s, project, effect, norm.approval)
  );
}

export function sign(s: Store, approval: Item) {
  const { projectId, binding, effect, authority, persistent } = approval.details;
  ensure(
    persistent &&
      authority !== "other" &&
      Object.hasOwn(effectTitles, effect) &&
      effect !== "login",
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
      binding,
      effect,
      approval: approval.id,
      by: "owner",
      signature: signature(s, project, effect, approval.id),
    },
    normId(projectId, effect),
  );
}

export function visibleNorms(s: Store) {
  return s.all("norm").flatMap((norm) => {
    const project = s.get(norm.projectId);
    return project && allowed(s, project, norm.effect)
      ? [
          {
            id: norm.id,
            projectId: norm.projectId,
            title: effectTitles[norm.effect as Effect],
          },
        ]
      : [];
  });
}

export function actionScope(
  s: Store,
  details: Record<string, unknown>,
  effect: Effect | undefined,
  shell: boolean,
  authority: string,
) {
  const directory =
    typeof details.directory === "string" ? details.directory : undefined;
  const namespace =
    typeof details.namespace === "string" ? details.namespace : undefined;
  const project = directory ? projectAt(s, namespace, directory) : undefined;
  const taskId = typeof details.taskId === "string" ? details.taskId : undefined;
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
  if (
    !owner?.binding ||
    !effect ||
    !directory ||
    owner.directory !== directory
  )
    return { authority };
  let persistent = authority !== "other" && effect !== "login";
  let program: "ask" | "allow" | undefined;
  if (shell) {
    const programs = new Set<string>();
    const command =
      details.args && typeof details.args === "object" && "command" in details.args
        ? String((details.args as { command?: unknown }).command ?? "")
        : "";
    const targets = commandTargets(String(details.name), command, directory, namespace, programs);
    const levels = [...programs].map(
      (name) =>
        owner.programs?.find((rule: { glob: string }) =>
          matchesGlob(name, rule.glob),
        )?.level,
    );
    ensure(!levels.includes("deny"), "This program is disabled for the project", 403);
    if (levels.includes("ask")) program = "ask";
    else if (
      levels.length &&
      levels.every((level) => level === "allow") &&
      ["read", "change"].includes(effect)
    )
      program = "allow";
    persistent &&= targets.every(
      (target) =>
        (target.effect === effect || target.effect === "read") &&
        containsPath(
          directory,
          namespace ? target.path : canonical(target.path),
          namespace,
        ),
    );
  }
  return {
    authority,
    projectId: owner.id,
    binding: owner.binding,
    persistent,
    program,
    effectTitle: effectTitles[effect],
  };
}
