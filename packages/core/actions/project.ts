import {
  bindProject,
  createProject,
  directoryTarget,
} from "../../permissions/projects.ts";
import { bindSshProject } from "../../permissions/sshProjects.ts";
import { sshTargetSchema } from "../../contracts/workspace.ts";
import { ensure } from "../../storage/index.ts";
import { invalidateProjectSessions } from "../../runtimes/session.ts";
import type { ActionHandler } from "./types.ts";

export const projectActions: Record<string, ActionHandler> = {
  "project.add": ({ core, chat, args }) => {
    if (args.kind !== "ssh")
      return createProject(core.s, chat, args.title);
    const ssh = sshTargetSchema.parse({
      target: args.target,
      port: args.port === undefined || args.port === "" ? 22 : Number(args.port),
      ...(args.user ? { user: String(args.user) } : {}),
      folder: args.folder,
    });
    const project = createProject(core.s, chat, args.title);
    return core.s.patch(project.id, {
      workspaceKind: "ssh",
      target: ssh.target,
      port: ssh.port,
      ...(ssh.user ? { user: ssh.user } : {}),
      folder: ssh.folder,
    });
  },
  "project.unbind": ({ core, need, id }) => {
    const project = need("project");
    invalidateProjectSessions(core.s, id);
    return core.s.patch(id, {
      directory: null,
      identity: null,
      binding: null,
      namespace: null,
    });
  },
  "project.bind": async ({ core, chat, args, need }) => {
    const project = need("project");
    if (project.workspaceKind === "ssh") {
      ensure(args.confirmed, "需要确认 SSH 目录授权");
      return bindSshProject(core.chats, chat, project);
    }
    ensure(args.confirmed, "需要确认本地目录授权");
    return bindProject(
      core.chats,
      chat,
      project,
      directoryTarget(core.s, args.directory),
    );
  },
};
