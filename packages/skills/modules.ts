import {
  parse,
  type AnyNode,
  type Node,
  type Position,
  type Program,
} from "acorn";
import { err } from "../core/problem.ts";
import { Problem } from "../storage/index.ts";

export type Entry = "program" | "test" | "check";
type Sources = Partial<Record<Entry, string>>;
type Module = { code: string; names: Set<string> };

export class SkillModuleError extends Problem {
  diagnostic: {
    file: string;
    line: number;
    column: number;
    code: string;
    message: string;
  };

  constructor(entry: Entry, at: Position, code: string, message: string) {
    const file = entry + ".mjs";
    const line = at.line;
    const column = at.column + 1;
    message = err(message);
    super(`${file}:${line}:${column} ${message}`, 422);
    this.diagnostic = { file, line, column, code, message };
  }
}

function syntax(entry: Entry, source: string) {
  try {
    return parse(source, {
      ecmaVersion: "latest",
      sourceType: "module",
      locations: true,
    });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const location = (error as SyntaxError & { loc: Position }).loc;
    throw new SkillModuleError(
      entry,
      location,
      "SYNTAX",
      "Check syntax: " + error.message.replace(/ \(\d+:\d+\)$/, ""),
    );
  }
}

// Module-only expressions cannot survive conversion into a sandbox function.
function validateExpressions(entry: Entry, tree: Program) {
  const pending: [AnyNode, boolean][] = [[tree, true]];
  while (pending.length) {
    const [node, top] = pending.pop()!;
    if (
      node.type === "ImportExpression" ||
      (node.type === "MetaProperty" && node.meta.name === "import")
    )
      throw new SkillModuleError(
        entry,
        node.loc!.start,
        "MODULE_ACCESS",
        "Use static named imports from ./program.mjs only.",
      );
    if (
      top &&
      (node.type === "AwaitExpression" ||
        (node.type === "ForOfStatement" && node.await))
    )
      throw new SkillModuleError(
        entry,
        node.loc!.start,
        "TOP_LEVEL_AWAIT",
        "Move await into an async function.",
      );
    const outside =
      top &&
      ![
        "FunctionDeclaration",
        "FunctionExpression",
        "ArrowFunctionExpression",
      ].includes(node.type);
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === "string")
          pending.push([child, outside]);
    }
  }
}

function compile(entry: Entry, source: string, program?: Module): Module {
  const tree = syntax(entry, source);
  validateExpressions(entry, tree);
  const fail = (node: Node, code: string, message: string): never => {
    throw new SkillModuleError(entry, node.loc!.start, code, message);
  };
  const functions = new Set<string>();
  const exports = new Map<string, { local: string; node: Node }>();
  const imports: string[] = [];
  const body: string[] = [];
  for (const statement of tree.body) {
    if (statement.type === "ImportDeclaration") {
      if (
        !program ||
        statement.source.value !== "./program.mjs" ||
        !statement.specifiers.length ||
        statement.attributes.length
      )
        return fail(
          statement,
          "IMPORT_SOURCE",
          "Only test and check scripts can import named functions from ./program.mjs.",
        );
      for (const binding of statement.specifiers) {
        if (
          binding.type !== "ImportSpecifier" ||
          binding.imported.type !== "Identifier"
        )
          return fail(
            binding,
            "IMPORT_FORM",
            "Use named imports, for example import { main as run } from './program.mjs'.",
          );
        const name = binding.imported.name;
        if (!program.names.has(name))
          return fail(
            binding,
            "UNKNOWN_EXPORT",
            `program.mjs does not export "${name}"; check the name or export declaration.`,
          );
        imports.push(`[${JSON.stringify(name)}]:${binding.local.name}`);
      }
      continue;
    }
    if (
      statement.type === "ExportAllDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
    )
      return fail(
        statement,
        "EXPORT_FORM",
        "Use named function exports, for example export function main() {}.",
      );
    const named = statement.type === "ExportNamedDeclaration";
    if (named) {
      if (statement.source)
        return fail(statement, "RE_EXPORT", "Export functions defined in this file directly.");
      for (const item of statement.specifiers) {
        if (
          item.local.type !== "Identifier" ||
          item.exported.type !== "Identifier" ||
          item.exported.name === "default"
        )
          return fail(item, "EXPORT_FORM", "Use named function exports.");
        exports.set(item.exported.name, { local: item.local.name, node: item });
      }
    }
    const node = named ? statement.declaration : statement;
    if (!node) continue;
    const register = (name: string) => {
      functions.add(name);
      if (named) exports.set(name, { local: name, node });
    };
    if (node.type === "FunctionDeclaration" && !node.generator)
      register(node.id.name);
    else if (node.type === "VariableDeclaration" && node.kind === "const") {
      for (const item of node.declarations) {
        if (
          item.id.type === "Identifier" &&
          (item.init?.type === "ArrowFunctionExpression" ||
            (item.init?.type === "FunctionExpression" && !item.init.generator))
        )
          register(item.id.name);
        else if (named)
          return fail(item, "EXPORT_TYPE", "Export only regular or async functions.");
      }
    } else if (named)
      return fail(node, "EXPORT_TYPE", "Export only regular or async functions.");
    body.push(source.slice(node.start, node.end));
  }
  const fields: string[] = [];
  for (const [name, { local, node }] of exports) {
    if (!functions.has(local))
      return fail(
        node,
        "EXPORT_TYPE",
        `Define "${local}" as a regular or async function.`,
      );
    fields.push(`[${JSON.stringify(name)}]:${local}`);
  }
  if (!exports.has("main"))
    return fail(tree, "MISSING_MAIN", "Missing entry; export a main function.");
  // Evaluate dependencies outside the consumer's lexical scope, exactly once.
  const bindings = imports.length
    ? `const {${imports.join(",")}}=arguments[0];`
    : "";
  const code = `(function(){"use strict";${bindings}\n${body.join(";\n")}\n;return {${fields.join(",")}};\n})(${imports.length ? program!.code : ""})`;
  return { code, names: new Set(exports.keys()) };
}

export function compileSkill(sources: Sources, only?: Entry) {
  const entries: Partial<Record<Entry, string>> = {};
  if (
    sources.program === undefined &&
    sources.test === undefined &&
    sources.check === undefined
  )
    return entries;
  const program = compile("program", sources.program ?? "");
  entries.program = program.code;
  for (const entry of ["test", "check"] as const) {
    if (only && only !== entry) continue;
    if (entry === "test" || sources[entry] !== undefined)
      entries[entry] = compile(entry, sources[entry] ?? "", program).code;
  }
  return entries;
}
