import { parse } from "acorn";
import { CodeMode } from "../tools/code.ts";
import type { Tools } from "../tools/index.ts";
import { ensure } from "../storage/index.ts";

export type Entry = "program" | "test" | "check";

function moduleBody(source: string, program?: string) {
  const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  let exported = false;
  let imported = false;
  const body = ast.body
    .map((node) => {
      if (node.type === "ImportDeclaration") {
        const [binding] = node.specifiers;
        ensure(
          !imported &&
            program &&
            node.source.value === "./program.mjs" &&
            node.specifiers.length === 1 &&
            binding.type === "ImportSpecifier" &&
            binding.imported.type === "Identifier" &&
            binding.imported.name === "main",
          "仅支持从 ./program.mjs 导入 main",
        );
        imported = true;
        return "const " + binding.local.name + " = " + program + ";";
      }
      if (node.type === "ExportNamedDeclaration") {
        const declaration = node.declaration;
        ensure(
          declaration?.type === "FunctionDeclaration" &&
            declaration.id.name === "main",
          "请导出 main 函数",
        );
        exported = true;
        return source.slice(declaration.start, declaration.end);
      }
      return source.slice(node.start, node.end);
    })
    .join("\n");
  ensure(exported, "技能需要导出 main 函数");
  return "(()=>{\n" + body + "\nreturn main;\n})()";
}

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
  const program = moduleBody(skill.program);
  const main =
    entry === "program" ? program : moduleBody(skill[entry], program);
  return new CodeMode().run(
    "return await " + main + "(load('input'));",
    tools,
    signal,
    input,
    timeout,
  );
}
