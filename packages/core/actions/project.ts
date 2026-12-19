import {
  bindProject,
  createProject,
  directoryTarget,
} from "../../permissions/projects.ts";
import { ensure } from "../../storage/index.ts";
import { invalidateProjectSessions } from "../../runtimes/session.ts";
import type { ActionHandler } from "./types.ts";

export const projectActions: Record<string, ActionHandler> = {
  "project.add": ({ core, chat, args }) =>
    core.s.tx(() => createProject(core.s, chat, args.title)),
  "project.unbind": ({ core, need, id }) => {
    need("project");
    invalidateProjectSessions(core.s, id);
    return core.s.patch(id, { directory: null, identity: null, binding: null });
  },
  "project.bind": ({ core, chat, args, need }) => {
    const project = need("project");
    ensure(args.confirmed, "需要确认本地目录授权");
    return bindProject(
      core.chats,
      chat,
      project,
      directoryTarget(core.s, args.directory),
    );
  },
};
