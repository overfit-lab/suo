import { isDeepStrictEqual } from "node:util";
import { learningCapabilities } from "../contracts/policies.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { skillTimeoutSeconds } from "../contracts/skills.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { digest, ensure } from "../storage/index.ts";
import {
  currentVersion,
  skillContent,
  versionContent,
  type SkillDraft,
  type SkillTestResult,
  type SkillVersion,
} from "./definition.ts";
import { runProgram, type Entry } from "./program.ts";

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function skillCwd(work: Life, conversationId: string) {
  const store = work.s;
  const conversation = store.need(conversationId, "conversation");
  const workspace = conversation.workspaceId
    ? work.workspaces.get(String(conversation.workspaceId))
    : undefined;
  ensure(!workspace?.ssh, "Skill programs cannot run in an SSH workspace", 403);
  return workspace?.root || store.home;
}

export async function selfTest(
  work: Life,
  conversationId: string,
  draft: SkillDraft,
  signal?: AbortSignal,
): Promise<SkillTestResult> {
  const content = versionContent({
    version: 1,
    hash: "",
    status: "proposed",
    history: [],
    originConversationId: conversationId,
    created: Date.now(),
    ...skillContent(draft),
  });
  if (!draft.program || !draft.test) {
    return { ok: true, reason: "", time: Date.now(), samples: 0 };
  }
  let ok = false;
  let reason = "";
  try {
    const cwd = skillCwd(work, conversationId);
    const tested = await runProgram(
      content,
      "test",
      {},
      cwd,
      signal ?? new AbortController().signal,
      skillTimeoutSeconds(work.s.prefs(), "test") * 1000,
    );
    ensure(
      tested === true || tested?.ok === true,
      "test main() must return true or {ok:true}",
    );
    for (const sample of draft.examples ?? []) {
      const got = await runProgram(
        content,
        "program",
        sample.input,
        cwd,
        signal ?? new AbortController().signal,
        skillTimeoutSeconds(work.s.prefs(), "program") * 1000,
      );
      ensure(
        isDeepStrictEqual(got, sample.expected),
        "Replay result does not match expected output",
      );
    }
    ok = true;
  } catch (error) {
    if (signal?.aborted) throw error;
    reason = message(error);
  }
  return { ok, reason, time: Date.now(), samples: draft.examples?.length ?? 0 };
}

export async function runVersion(
  work: Life,
  conversationId: string,
  skill: Item | undefined,
  version: SkillVersion,
  entry: Entry,
  value: unknown,
  signal?: AbortSignal,
) {
  const store = work.s;
  ensure(
    digest(versionContent(version)) === version.hash,
    "Program version digest mismatch; execution stopped",
  );
  ensure(
    version.kindName === "program" && version.program,
    "Select a program skill",
  );
  const cwd = skillCwd(work, conversationId);
  const controller = new AbortController();
  const active = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  const checkExecution = () => {
    const caller = store.need(conversationId, "conversation");
    ensure(
      !caller.archived &&
        caller.visibility !== "shared" &&
        !isReadOnly(caller.permission) &&
        learningCapabilities(store.prefs()["learning.mode"]).execute,
      "Confirm that this conversation allows running skills",
      403,
    );
    if (!skill) return;
    const latest = store.get(skill.id);
    const selected = latest ? currentVersion(latest) : undefined;
    ensure(
      latest && selected?.hash === version.hash,
      "Skill changed during execution",
    );
  };
  const changed = ({ ref }: { ref: string }) => {
    if (![skill?.id, conversationId, "preferences"].filter(Boolean).includes(ref))
      return;
    try {
      checkExecution();
    } catch (error) {
      controller.abort(error);
    }
  };
  try {
    checkExecution();
    store.events.on("event", changed);
    return await runProgram(
      version,
      entry,
      value,
      cwd,
      active,
      skillTimeoutSeconds(store.prefs(), entry) * 1000,
    );
  } finally {
    store.events.off("event", changed);
    controller.abort();
  }
}
