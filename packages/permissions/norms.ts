import { executionChat } from "../context/projectScope.ts";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { digest, ensure, type Store } from "../storage/index.ts";
import { runAuthority, requireAuthority } from "./authority.ts";
import { type Item } from "../contracts/index.ts";
import { effectTitles, type Effect } from "./effects.ts";
import { projectLookup } from "./projects.ts";
import { canonical, containsPath } from "./directories.ts";
import { shellTargets } from "./shell.ts";

function signature(s: Store, project: Item, effect: Effect, approval: string) {
  const key = join(s.home, "owner.key");
  if (!existsSync(key))
    writeFileSync(key, randomBytes(32), { mode: 0o600, flag: "wx" });
  return createHmac("sha256", readFileSync(key))
    .update(
      JSON.stringify(["allow", project.id, project.binding, effect, approval]),
    )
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
  const { projectId, binding, effect, authority, persistent } =
    approval.details;
  ensure(
    persistent &&
      authority !== "other" &&
      Object.hasOwn(effectTitles, effect) &&
      effect !== "login",
    "Choose an operation that can be persistently authorized",
    403,
  );
  const project = s.need(projectId, "project");
  ensure(project.binding && project.binding === binding, "Project authorization changed", 409);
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
  return s.all("norm").flatMap((n) => {
    const project = s.get(n.projectId);
    return project && allowed(s, project, n.effect)
      ? [
          {
            id: n.id,
            projectId: n.projectId,
            title: effectTitles[n.effect as Effect],
          },
        ]
      : [];
  });
}
export function actionScope(
  s: Store,
  chat: string,
  details: Record<string, any>,
  effect: Effect | undefined,
  shell: boolean,
) {
  const authority = runAuthority(s, chat, details.runId, details.taskId);
  const task = details.taskId && s.get(details.taskId);
  const conversation = executionChat(s, chat);
  const copy = task?.copy ?? task?.inheritedCopy ?? conversation.copy;
  const project =
    copy && details.directory === copy.directory
      ? s.get(task?.projectId || conversation.projectId || "")
      : details.directory
        ? projectLookup(s, details.namespace)(details.directory)
        : s.get(conversation.projectId);
  requireAuthority(authority, project, effect);
  if (authority === "other")
    ensure(
      ![
        "task_create",
        "delegate",
        "review",
        "chat_open",
        "workspace_request",
      ].includes(details.name),
      "Ask the owner to start tasks",
      403,
    );
  if (
    !project?.binding ||
    !effect ||
    (details.directory && !copy && project.directory !== details.directory)
  )
    return { authority };
  if (
    !details.directory &&
    !(project.connector && project.connector === details.connector) &&
    !(project.projectKind === "browser" && details.name === "browser")
  )
    return { authority };
  let persistent = authority !== "other" && effect !== "login";
  let program: "ask" | "allow" | undefined;
  if (shell) {
    const programs = new Set<string>();
    const targets = shellTargets(
      details.args.command,
      details.directory,
      programs,
    );
    const levels = [...programs].map(
      (name) =>
        project.programs?.find((rule: { glob: string }) =>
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
      (t) =>
        (t.effect === effect || t.effect === "read") &&
        containsPath(
          details.directory,
          project.namespace ? t.path : canonical(t.path),
        ),
    );
  }
  return {
    authority,
    projectId: project.id,
    binding: project.binding,
    persistent,
    program,
    effectTitle: effectTitles[effect],
  };
}
