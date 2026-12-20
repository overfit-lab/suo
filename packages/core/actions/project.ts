import { checkpoint, restore } from "../../permissions/snapshots.ts";
import { z } from "zod";
import {
  bindProject,
  clearProjectAccess,
  unbindProject,
  createProject,
  directoryTarget,
} from "../../permissions/projects.ts";
import { bindSshProject } from "../../permissions/sshProjects.ts";
import { sshTargetSchema } from "../../contracts/workspace.ts";
import {
  projectKinds,
  isDirectoryProject,
  defaultProjectId,
} from "../../contracts/project.ts";
import {
  defaultProjectRoot,
  validateProjectQuota,
} from "../../permissions/defaultProject.ts";
import { ensure, uid, type Store } from "../../storage/index.ts";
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
function applicationBinding(store: Store, kind: string, connector?: string) {
  if (kind === "browser") return { binding: uid("binding") };
  ensure(
    connector && store.need(connector, "connector").enabled,
    "请选择可用的连接器",
  );
  return { binding: uid("binding"), connector };
}
export const projectActions: Record<string, ActionHandler> = {
  "project.snapshot": ({ core, chat, need }) => {
    const { id, created } = checkpoint(core.s, chat, need("project"));
    return { id, created };
  },
  "snapshot.restore": ({ core, need, args }) => {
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
      const row = createProject(core.s, args.title, kind);
      const options = settings.parse(args);
      ensure(
        !options.check || isDirectoryProject(kind),
        "仅目录项目支持检查命令",
      );
      if (kind === "folder") {
        const project = core.s.patch(row.id, options);
        if (!args.directory) return project;
        ensure(args.confirmed === true, "请确认目录授权");
        return bindProject(
          core.s,
          project,
          directoryTarget(core.s, args.directory),
        );
      }
      if (kind === "ssh")
        return core.s.patch(row.id, {
          ...options,
          ...sshTargetSchema.parse({
            target: args.target,
            port: Number(args.port || 22),
            ...(args.user ? { user: args.user } : {}),
            folder: args.folder,
          }),
        });
      return core.s.patch(row.id, {
        ...options,
        ...applicationBinding(core.s, kind, args.connector),
      });
    }),
  "project.configure": ({ core, need, args }) =>
    core.s.tx(() => {
      const row = need("project");
      const changes = settings.parse(args);
      ensure(
        !changes.check || isDirectoryProject(row.projectKind),
        "仅目录项目支持检查命令",
      );
      const root = args.directory !== undefined;
      const quota = args.quotaMB !== undefined;
      if (root || quota) ensure(row.id === defaultProjectId, "请选择默认项目");
      if (quota) validateProjectQuota(args.quotaMB);
      const target = root
        ? defaultProjectRoot(core.s, args.directory)
        : undefined;
      const moved = target && target.binding !== row.binding;
      const next = core.s.patch(
        row.id,
        {
          ...(moved ? clearProjectAccess(core.s, row.id) : {}),
          ...changes,
          ...target,
          ...(quota ? { quotaMB: args.quotaMB } : {}),
        },
        row.revision,
      );
      if (moved || next.check !== row.check || next.proactive !== row.proactive)
        core.watcher.stop(row.id);
      return next;
    }),
  "project.unbind": ({ core, need, id }) => {
    need("project");
    const updated = unbindProject(core.s, id);
    core.watcher.stop(id);
    return updated;
  },
  "project.bind": async ({ core, chat, args, need }) => {
    const project = need("project");
    ensure(project.id !== defaultProjectId, "请通过默认项目设置更改目录");
    ensure(args.confirmed === true, "请确认项目授权");
    if (project.projectKind === "ssh")
      return bindSshProject(core.s, chat, project);
    if (!isDirectoryProject(project.projectKind)) {
      ensure(!project.binding, "项目已连接", 409);
      return core.s.patch(
        project.id,
        applicationBinding(core.s, project.projectKind, project.connector),
        project.revision,
      );
    }
    return bindProject(
      core.s,
      project,
      directoryTarget(core.s, args.directory),
    );
  },
};
