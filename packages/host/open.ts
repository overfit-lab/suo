import { ensure, type Store } from "../storage/index.ts";
import { Workspaces, type WorkspaceRef } from "../workspaces/index.ts";
import { localHost } from "./local.ts";
import { sshHosts } from "./ssh.ts";
import type { Host } from "./types.ts";

export async function openWorkspaceHost(
  store: Store,
  workspace: WorkspaceRef,
  conversationId: string,
): Promise<{ host: Host; root: string }> {
  const workspaces = new Workspaces(store);
  workspaces.verify(workspace);
  if (!workspace.ssh) return { host: localHost, root: workspace.root };
  const host = await sshHosts(store).host(workspace.ssh, conversationId);
  const info = await host.inspect(workspace.ssh.folder);
  ensure(
    info.directory === workspace.root && info.identity === workspace.identity,
    "Directory changed; authorize again",
    409,
  );
  return { host, root: workspace.root };
}
