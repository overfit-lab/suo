import { isDeepStrictEqual } from "node:util";
import { learningCapabilities } from "../contracts/policies.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { skillTimeoutSeconds } from "../contracts/skills.ts";
import type { Item } from "../contracts/index.ts";
import type { SkillHost } from "./types.ts";
import { digest, ensure, uid } from "../storage/index.ts";
import {
  currentVersion,
  skillContent,
  versionContent,
  type SkillDraft,
  type SkillTestResult,
  type SkillVersion,
} from "./definition.ts";
import { recordSkillAttempt, type SkillAttemptStatus } from "./evidence.ts";
import {
  programFailureKind,
  runProgram,
  type Entry,
  type ProgramSource,
} from "./program.ts";

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function skillCwd(work: SkillHost, conversationId: string) {
  const store = work.s;
  const conversation = store.need(conversationId, "conversation");
  const workspace = conversation.workspaceId
    ? work.workspaces.get(String(conversation.workspaceId))
    : undefined;
  ensure(!workspace?.ssh, "Skill programs cannot run in an SSH workspace", 403);
  return workspace?.root || store.home;
}

function runEntry(
  work: SkillHost,
  cwd: string,
  content: ProgramSource,
  entry: Entry,
  value: unknown,
  signal: AbortSignal,
) {
  return runProgram(
    content,
    entry,
    value,
    cwd,
    signal,
    skillTimeoutSeconds(work.s.prefs(), entry) * 1000,
  );
}

export type SkillAttemptOptions = {
  trial?: boolean;
  receipt?: string;
  runId?: string;
  inputDigest?: string;
  recordStart?: boolean;
};

export async function selfTest(
  work: SkillHost,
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
    const active = signal ?? new AbortController().signal;
    const tested = await runEntry(work, cwd, content, "test", {}, active);
    ensure(
      tested === true || tested?.ok === true,
      "test main() must return true or {ok:true}",
    );
    for (const sample of draft.examples ?? []) {
      const got = await runEntry(
        work,
        cwd,
        content,
        "program",
        sample.input,
        active,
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
  work: SkillHost,
  conversationId: string,
  skill: Item | undefined,
  version: SkillVersion,
  entry: Entry,
  value: unknown,
  signal?: AbortSignal,
  options: SkillAttemptOptions = {},
) {
  const store = work.s;
  const trial = options.trial ?? (skill?.activeVersion !== version.version);
  const attempt = {
    conversationId,
    skill: skill?.id ?? "",
    version: version.version,
    hash: version.hash,
    entry,
    ...(options.runId ? { runId: options.runId } : {}),
    receipt: options.receipt ?? uid("skillRun"),
    trial,
    inputDigest: options.inputDigest ?? digest(value),
  };
  try {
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
      if (options.recordStart && skill) {
        recordSkillAttempt(store, {
          ...attempt,
          status: "running",
          counted: !trial,
        });
      }
      store.events.on("event", changed);
      return await runEntry(work, cwd, version, entry, value, active);
    } finally {
      store.events.off("event", changed);
      controller.abort();
    }
  } catch (error) {
    if (skill) {
      const kind = programFailureKind(error, signal);
      const status: SkillAttemptStatus =
        kind === "timeout"
          ? "timeout"
          : kind === "aborted"
            ? "aborted"
            : entry === "check"
              ? "check_failed"
              : "failed";
      recordSkillAttempt(store, {
        ...attempt,
        status,
        error: message(error).slice(0, 500),
        counted: !trial,
      });
    }
    throw error;
  }
}
