import { ensure, type Store } from "../storage/index.ts";
import type { Workspace } from "../permissions/directories.ts";
import { verifyWorkspace } from "../permissions/projects.ts";
import { localHost } from "./local.ts";
import { sshHosts } from "./ssh.ts";
import type { Host } from "./types.ts";

export async function openWorkspaceHost(
  store: Store,
  workspace: Workspace,
  chat: string,
): Promise<{ host: Host; root: string }> {
  if (!workspace.ssh) {
    const root = verifyWorkspace(store, chat, workspace);
    return { host: localHost, root };
  }
  const host = await sshHosts(store).host(workspace.ssh, chat);
  const info = await host.inspect(workspace.ssh.folder);
  ensure(
    info.directory === workspace.directory &&
      info.identity === workspace.identity,
    "目录已变化，请重新授权",
    409,
  );
  return { host, root: workspace.directory };
}
