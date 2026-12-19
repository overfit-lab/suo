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
  ensure(skill.program && skill[entry], "没有对应的可执行程序");
  signal.throwIfAborted();
  ensure(
    Buffer.byteLength(JSON.stringify({ input })) <= 2097152,
    "技能输入超过 2 MiB",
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
