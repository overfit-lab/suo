import type { Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { sshNamespace, sshTargetSchema } from "../contracts/workspace.ts";
import { checkSshFolder } from "../host/paths.ts";
import { sshHosts } from "../host/ssh.ts";
import { bindProject } from "./projects.ts";

export async function bindSshProject(s: Store, chat: string, project: Item) {
  const ssh = sshTargetSchema.parse({
    target: project.target,
    port: project.port ?? 22,
    ...(project.user ? { user: project.user } : {}),
    folder: project.folder,
  });
  checkSshFolder(ssh.folder);
  const host = await sshHosts(s).host(ssh, chat);
  const info = await host.inspect(ssh.folder);
  return bindProject(s, project, {
    directory: info.directory,
    identity: info.identity,
    namespace: sshNamespace(ssh),
  });
}
