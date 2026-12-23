import { parser } from "@lezer/python";
import type { SyntaxNode } from "@lezer/common";

const functions = new Set([
  "print",
  "len",
  "min",
  "max",
  "sum",
  "sorted",
  "str",
  "repr",
  "abs",
  "round",
  "int",
  "float",
  "bool",
]);
const literals = new Set(["Number", "String", "Boolean", "None"]);
const containers = new Set([
  "ArrayExpression",
  "TupleExpression",
  "DictionaryExpression",
  "ParenthesizedExpression",
]);

function children(node: SyntaxNode) {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    result.push(child);
  return result;
}

export function pythonReads(
  program: string,
  args: string[],
): string[] | undefined {
  if (
    !/^python(?:3(?:\.\d+)?)?$/.test(program) ||
    args.length !== 2 ||
    args[0] !== "-c"
  )
    return;
  const code = args[1];
  if (!code || code.length > 16384) return;
  const root = parser.parse(code).topNode;
  const paths: string[] = [];
  const text = (node: SyntaxNode) => code.slice(node.from, node.to);
  function literal(node: SyntaxNode) {
    return node.name === "String"
      ? /^(["'])([^"'\\\r\n]+)\1$/.exec(text(node))?.[2]
      : undefined;
  }
  function expression(node: SyntaxNode): boolean {
    if (literals.has(node.name)) return true;
    const parts = children(node);
    if (containers.has(node.name))
      return parts.every(
        (part) => /^[\[\](){},:]$/.test(part.name) || expression(part),
      );
    if (node.name === "BinaryExpression" || node.name === "UnaryExpression")
      return parts.every((part) => part.name === "ArithOp" || expression(part));
    if (node.name !== "CallExpression" || parts.length !== 2) return false;
    const [callee, list] = parts;
    if (list.name !== "ArgList") return false;
    const values = children(list).filter(
      (part) => !["(", ")", ","].includes(part.name),
    );
    if (callee.name === "VariableName" && functions.has(text(callee)))
      return values.every(expression);
    if (callee.name !== "MemberExpression" || values.length) return false;
    const [file, dot, method] = children(callee);
    if (
      file.name !== "CallExpression" ||
      dot?.name !== "." ||
      !method ||
      !["read", "readline", "readlines"].includes(text(method))
    )
      return false;
    const [open, parameters] = children(file);
    if (text(open) !== "open" || parameters?.name !== "ArgList") return false;
    const inputs = children(parameters).filter(
      (part) => !["(", ")", ","].includes(part.name),
    );
    const path = inputs[0] && literal(inputs[0]);
    if (
      !path ||
      inputs.length > 2 ||
      (inputs[1] && !["r", "rb", "rt"].includes(literal(inputs[1]) ?? ""))
    )
      return false;
    paths.push(path);
    return true;
  }
  function statement(node: SyntaxNode): boolean {
    if (node.name === "StatementGroup")
      return children(node).every(
        (child) => child.name === ";" || statement(child),
      );
    return (
      node.name === "ExpressionStatement" && children(node).every(expression)
    );
  }
  let valid = true;
  root.toTree().iterate({
    enter(node) {
      if (node.type.isError) valid = false;
    },
  });
  if (valid && root.firstChild && children(root).every(statement)) return paths;
}
