import { mainConversationId } from "../../contracts/conversation.ts";
import { checkpoint, restore } from "../../workspaces/snapshots.ts";
import { z } from "zod";
import { sshTargetSchema } from "../../contracts/workspace.ts";
import { projectKinds, defaultProjectId } from "../../contracts/project.ts";
import { invalidateProjectSessions, invalidateSessions } from "../../runtimes/session.ts";
import { ensure } from "../../storage/index.ts";
import type { ActionHandler } from "./types.ts";

const settings = z.object({
  proactive: z.enum(["off", "learn", "do"]).optional(),
  check: z.string().trim().max(4096).optional(),
  programs: z
    .array(
      z
        .object({
          glob: z.string().trim().min(1).max(256),
          level: z.enum(["deny", "ask", "allow"]),
        })
        .strict(),
    )
    .max(100)
    .optional(),
});

function syncSharedConversations(
  core: Parameters<ActionHandler>[0]["core"],
  projectId: string,
  previousWorkspaceId?: string,
) {
  const project = core.s.need(projectId, "project");
  const workspace = core.projects.workspace(projectId);
  if (!workspace) return;
  for (const conversation of core.s.all("conversation")) {
    if (conversation.projectId !== projectId) continue;
    if (
      conversation.id === mainConversationId ||
      conversation.workspaceMode === "shared" ||
      (previousWorkspaceId && conversation.workspaceId === previousWorkspaceId)
    ) {
      core.s.patchQuiet(conversation.id, {
        workspaceId: workspace.id,
      });
      invalidateSessions(core.s, conversation.id);
    }
  }
  invalidateProjectSessions(core.s, projectId);
}

export const projectActions: Record<string, ActionHandler> = {
  "project.snapshot": async ({ core, conversationId, need }) => {
    const { id, created } = await checkpoint(
      core.s,
      conversationId,
      need("project"),
    );
    return { id, created };
  },
  "snapshot.restore": async ({ core, need, args }) => {
    ensure(args.confirmed === true, "请确认恢复文件");
    return restore(core.s, need("snapshot"));
  },
  "norm.revoke": ({ core, need }) => {
    core.s.del(need("norm").id);
    return { ok: true };
  },
  "project.add": ({ core, args }) =>
    core.s.tx(() => {
      const kind = z.enum(projectKinds).parse(args.kind ?? "folder");
      const row = core.projects.create(String(args.title ?? ""), kind);
      const options = settings.parse(args);
      if (kind === "folder") {
        let project = core.s.patch(row.id, options);
        if (!args.directory) return project;
        ensure(args.confirmed === true, "请确认目录授权");
        project = core.projects.bind(
          project.id,
          core.projects.directoryTarget(String(args.directory)),
        );
        syncSharedConversations(core, project.id, project.workspaceId);
        return core.s.need(project.id, "project");
      }
      return core.s.patch(row.id, {
        ...options,
        ...sshTargetSchema.parse({
          target: args.target,
          port: Number(args.port || 22),
          ...(args.user ? { user: args.user } : {}),
          folder: args.folder,
        }),
      });
    }),
  "project.configure": ({ core, need, args }) =>
    core.s.tx(() => {
      const project = need("project");
      const previousWorkspaceId = project.workspaceId
        ? String(project.workspaceId)
        : undefined;
      const changes = settings.parse(args);
      const next = core.projects.configure(project.id, {
        ...changes,
        ...(args.directory !== undefined
          ? { directory: args.directory }
          : {}),
        ...(args.quotaMB !== undefined ? { quotaMB: args.quotaMB } : {}),
      });
      const moved = next.workspaceId !== previousWorkspaceId;
      const changed = moved || next.check !== project.check || next.proactive !== project.proactive;
      if (moved) syncSharedConversations(core, project.id, previousWorkspaceId);
      if (changed) core.watcher.stop(project.id);
      return next;
    }),
  "project.unbind": ({ core, need, id }) => {
    need("project");
    const previous = core.s.need(id, "project");
    const updated = core.projects.unbind(id);
    invalidateProjectSessions(core.s, id);
    core.watcher.stop(id);
    return updated;
  },
  "project.bind": async ({ core, args, need, conversationId }) => {
    const project = need("project");
    ensure(project.id !== defaultProjectId, "请通过默认项目设置更改目录");
    ensure(args.confirmed === true, "请确认项目授权");
    const bound =
      project.projectKind === "ssh"
        ? await core.projects.bindSsh(project.id, conversationId)
        : core.projects.bind(
            project.id,
            core.projects.directoryTarget(String(args.directory ?? "")),
          );
    syncSharedConversations(core, bound.id);
    return core.s.need(bound.id, "project");
  },
};
