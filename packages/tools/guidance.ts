import { instructions } from "../context/instructions.ts";
import {
  globalSkillSources,
  workspaceSkills,
} from "../context/workspaceSkills.ts";
import { localHost } from "../host/local.ts";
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
  const conversationId = run.conversationId ?? "main";
  const source = await openWorkspaceHost(work.s, workspace, conversationId);
  const [personal, rules, { index }] = await Promise.all([
    instructions({ host: localHost, root: work.s.home }, ["."], signal, true),
    instructions(source, ["."], signal),
    workspaceSkills(
      source,
      signal,
      globalSkillSources(work.s.home),
    ),
  ]);
  signal.throwIfAborted();
  return {
    userInstructions: personal || undefined,
    workspace: {
      ...work.workspaces.context(workspace),
      guide: rules || undefined,
      skills: index || undefined,
    },
  };
}
