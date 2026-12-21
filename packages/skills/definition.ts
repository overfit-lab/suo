import { z } from "zod";
import type { Item } from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";

export const skillGuide = `Skills are shared across chats. Each execution binds to the calling chat's workspace and permissions and uses independent state.
For a program skill, supply JavaScript strings program and test. Export main(input) in program returning {status:"ok",data} or {status:"escalate"|"needs_input"|"failed",reason}. Export main() in test returning true or {ok:true} after assertions. Optional check exports main({input,result}) returning true when the result passes. Optional examples are [{input, expected}].
Program, test and check may export named helper functions, including async functions and functions defined with const. Test and check can import named exports from "./program.mjs", including main under an alias. Keep await inside functions. Node.js, fetch, external modules and dynamic imports are unavailable.
A program can query and call authorized tools from the full tool registry with await tools.tool_search({query:"read,web_fetch"}) and then await tools.read({path}); delegation tools (delegate, review, wait_agents, send_agent, cancel_agent) and code_mode are unavailable inside skills.
Saving validates syntax and imports/exports for every file and reports errors with file, line and column before creating a version. Each program version requires user review before execution, including tests.`;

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
