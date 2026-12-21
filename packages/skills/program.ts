import { compileSkill, type Entry } from "./modules.ts";
import { CodeMode } from "../tools/code.ts";
import type { Tools } from "../tools/index.ts";
import { ensure } from "../storage/index.ts";

export async function runProgram(
  skill: Record<string, any>,
  entry: Entry,
  input: unknown,
  tools: Tools,
  signal: AbortSignal,
  timeout?: number,
): Promise<any> {
  ensure(skill.program && skill[entry], "No executable program for this entry");
  signal.throwIfAborted();
  ensure(
    Buffer.byteLength(JSON.stringify({ input })) <= 2097152,
    "Skill input exceeds 2 MiB",
  );
  const module = compileSkill(skill, entry)[entry];
  return new CodeMode().run(
    `return await (0, ${module}.main)(load('input'));`,
    tools,
    signal,
    input,
    timeout,
  );
}
