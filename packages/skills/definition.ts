import { z } from "zod";
import type { Item } from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";

export const skillGuide = `Skills are shared across conversations. Each execution runs as an isolated Node.js ESM subprocess in the calling conversation's workspace directory (local workspaces only).
For a program skill, supply JavaScript ESM strings program and test. Export main(input) in program returning {status:"ok",data} or {status:"escalate"|"needs_input"|"failed",reason}. Export main() in test returning true or {ok:true} after assertions. Optional check exports main({input,result}) returning true when the result passes. Optional examples are [{input, expected}].
Program, test and check are saved as program.mjs, test.mjs and check.mjs in a temporary directory and run with standard Node.js APIs and fetch available. Test and check can import named exports from "./program.mjs", including main under an alias. Agent tools and MCP calls are handled outside skills by the conversation or behavior tree. Each program version requires user review before execution, including tests.`;

export const skillSchema = z.object({
  title: z.string().min(1).max(100).describe("Skill name"),
  description: z
    .string()
    .min(1)
    .max(16384)
    .describe("When to use, steps, checks and limits"),
  program: z.string().max(120000).optional().describe("JavaScript program source"),
  test: z.string().max(64000).optional().describe("JavaScript test source"),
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
export function requireSkillGrant(skill: Item) {
  if (skill.kindName === "program")
    ensure(
      skill.hash && skill.sharedToolsGrant === skill.hash,
      "Authorize this version in the skill details first",
      403,
    );
}

export function readyProgram(skill: Item) {
  return (
    skill.kindName === "program" &&
    skill.enabled &&
    skill.status === "effective" &&
    skill.tested?.ok &&
    !skill.archived &&
    skill.hash &&
    skill.sharedToolsGrant === skill.hash
  );
}
