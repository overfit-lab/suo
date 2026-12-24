import { mainConversationId } from "../contracts/conversation.ts";
import { workspaceInstructionBundle } from "../context/workspaceSkills.ts";
import { openWorkspaceHost } from "../host/open.ts";
import type { Life } from "../core/life.ts";
import type { RunContext } from "../contracts/run.ts";

export async function turnWorkspace(
  work: Life,
  run: RunContext,
  signal: AbortSignal,
) {
  const workspace = run.workspace;
  if (!workspace) return {};
  const conversationId = run.conversationId ?? mainConversationId;
  const source = await openWorkspaceHost(work.s, workspace, conversationId);
  const bundle = await workspaceInstructionBundle(
    source,
    work.s.home,
    signal,
  );
  return {
    userInstructions: bundle.userInstructions,
    workspace: {
      ...work.workspaces.context(workspace),
      guide: bundle.guide,
      skills: bundle.skills,
    },
  };
}
