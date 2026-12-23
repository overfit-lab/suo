import { z } from "zod";
import type { Item } from "../contracts/index.ts";
import { digest } from "../storage/index.ts";

export const skillGuide = `Skills are shared across conversations. Each execution runs as an isolated Node.js ESM subprocess in the calling conversation's workspace directory (local workspaces only).
An instruction skill has title and description only. A program skill must supply both program and test. Export main(input) in program returning {status:"ok",data} or {status:"escalate"|"needs_input"|"failed",reason}. Export main() in test returning true or {ok:true} after assertions. Optional check exports main({input,result}) returning true when the result passes. Optional examples are [{input, expected}].
Program, test and check are saved as program.mjs, test.mjs and check.mjs in a temporary directory and run with standard Node.js APIs and fetch available. Test and check can import named exports from "./program.mjs", including main under an alias. Agent tools and MCP calls are handled outside skills by the conversation or behavior tree.
When a skill is submitted, its test and examples run automatically before admission; a failed self-test leaves the current skill unchanged. Submitting an existing skill creates a new version. Under review_first the version waits for owner approval; under on it takes effect immediately and can be rolled back.`;

const rawSkillSchema = z.object({
  title: z.string().trim().min(1).max(100).describe("Skill name"),
  description: z
    .string()
    .min(1)
    .max(16384)
    .describe("When to use, steps, checks and limits"),
  program: z
    .string()
    .max(120000)
    .optional()
    .describe("JavaScript program source; requires test"),
  test: z
    .string()
    .max(64000)
    .optional()
    .describe("JavaScript test source; requires program"),
  check: z
    .string()
    .max(32000)
    .optional()
    .describe("Optional checker source"),
  examples: z
    .array(z.object({ input: z.any(), expected: z.any() }))
    .max(30)
    .default([])
    .describe("Optional [{input, expected}] examples"),
});

export const skillSchema = rawSkillSchema.superRefine((draft, ctx) => {
  const hasProgram = !!draft.program?.trim();
  const hasTest = !!draft.test?.trim();
  if (hasProgram !== hasTest) {
    ctx.addIssue({
      code: "custom",
      path: [hasProgram ? "test" : "program"],
      message: "an executable skill needs both its program and its test",
    });
  }
  if (draft.check?.trim() && !hasProgram) {
    ctx.addIssue({
      code: "custom",
      path: ["check"],
      message: "a checker requires a program",
    });
  }
});

export type SkillDraft = z.infer<typeof skillSchema>;

export type SkillTestResult = {
  ok: boolean;
  reason: string;
  time: number;
  samples: number;
};

export type SkillEvidence = {
  passed: boolean;
  proof: string;
  at: number;
};

export type SkillStatus = "proposed" | "provisional" | "effective";

export type SkillVersion = {
  version: number;
  hash: string;
  title: string;
  description: string;
  kindName: "program" | "instructions";
  program?: string;
  test?: string;
  check?: string;
  examples: { input: unknown; expected: unknown }[];
  status: SkillStatus;
  tested?: SkillTestResult;
  history: SkillEvidence[];
  source?: string;
  originConversationId: string;
  created: number;
};

export function parseSkillDraft(input: unknown): SkillDraft {
  const parsed = skillSchema.parse(input);
  return {
    title: parsed.title.trim(),
    description: parsed.description,
    ...(parsed.program?.trim() ? { program: parsed.program } : {}),
    ...(parsed.test?.trim() ? { test: parsed.test } : {}),
    ...(parsed.check?.trim() ? { check: parsed.check } : {}),
    examples: parsed.examples ?? [],
  };
}

export function skillTitleKey(title: string) {
  return title.trim().toLowerCase();
}

export function skillKind(draft: Pick<SkillDraft, "program">) {
  return draft.program ? ("program" as const) : ("instructions" as const);
}

export function skillContent(
  draft: Pick<SkillDraft, "title" | "description" | "program" | "test" | "check" | "examples">,
) {
  return {
    title: draft.title,
    description: draft.description,
    kindName: skillKind(draft),
    ...(draft.program ? { program: draft.program } : {}),
    ...(draft.test ? { test: draft.test } : {}),
    ...(draft.check ? { check: draft.check } : {}),
    examples: draft.examples ?? [],
  };
}

export function versionContent(version: SkillVersion) {
  return skillContent({
    title: version.title,
    description: version.description,
    program: version.program,
    test: version.test,
    check: version.check,
    examples: version.examples ?? [],
  });
}

export function versionHash(draft: Pick<SkillDraft, "title" | "description" | "program" | "test" | "check" | "examples">) {
  return digest(skillContent(draft));
}

export function activeVersion(skill: Item): SkillVersion | undefined {
  if (skill.activeVersion == null) return undefined;
  return (skill.versions ?? []).find(
    (version: SkillVersion) => version.version === skill.activeVersion,
  );
}

export function currentVersion(skill: Item): SkillVersion | undefined {
  return (
    activeVersion(skill) ??
    (skill.pendingVersion == null
      ? undefined
      : (skill.versions ?? []).find(
          (version: SkillVersion) =>
            version.version === skill.pendingVersion,
        ))
  );
}

export function createVersion(
  draft: SkillDraft,
  conversationId: string,
  source: string | undefined,
  version: number,
  status: SkillStatus,
  tested?: SkillTestResult,
): SkillVersion {
  return {
    version,
    hash: versionHash(draft),
    ...skillContent(draft),
    status,
    ...(tested ? { tested } : {}),
    history: [],
    ...(source ? { source } : {}),
    originConversationId: conversationId,
    created: Date.now(),
  };
}

export type SkillReadiness = {
  active?: SkillVersion;
  version?: SkillVersion;
  kindName: "program" | "instructions";
  status: SkillStatus;
  enabled: boolean;
  archived: boolean;
  pendingReview: boolean;
  tested: boolean;
  listed: boolean;
  executable: boolean;
};

/** Single readiness decision for discovery, approval, tree binding and execution. */
export function skillReadiness(skill: Item): SkillReadiness {
  const active = activeVersion(skill);
  const current = active ?? currentVersion(skill);
  const kindName: "program" | "instructions" =
    (current?.kindName ?? skill.kindName) === "program"
      ? "program"
      : "instructions";
  const enabled = !!skill.enabled;
  const archived = !!skill.archived;
  const status = (active?.status ?? skill.status) as SkillStatus;
  const approved =
    enabled &&
    !archived &&
    !!active &&
    (active.status === "provisional" || active.status === "effective");
  const tested = !!active?.tested?.ok;
  const listed =
    approved &&
    (kindName !== "program" || (!!active?.program && tested));
  return {
    active,
    version: current,
    kindName,
    status,
    enabled,
    archived,
    pendingReview: skill.pendingVersion != null,
    tested,
    listed,
    executable: listed && kindName === "program" && !!active?.program && tested,
  };
}

export function skillView(skill: Item) {
  const readiness = skillReadiness(skill);
  const tested = readiness.version?.tested ?? skill.tested;
  return {
    id: skill.id,
    title: skill.title,
    description: skill.description,
    kindName: readiness.kindName,
    status: readiness.status,
    enabled: readiness.enabled,
    ...(readiness.pendingReview ? { pendingReview: true } : {}),
    tested: tested
      ? { ok: !!tested.ok, reason: tested.reason ?? "" }
      : undefined,
  };
}

export function mirrorVersion(version: SkillVersion, skill: Item) {
  return {
    ...skillContent(version),
    hash: version.hash,
    tested: version.tested,
    status: version.status,
    history: version.history ?? [],
    activeVersion: version.version,
    version: Math.max(
      version.version,
      ...(skill.versions ?? []).map((row: SkillVersion) => row.version),
    ),
  };
}

export function readyProgram(skill: Item) {
  return skillReadiness(skill).executable;
}
