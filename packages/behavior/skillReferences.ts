import type { Node } from "./evaluator.ts";

export function referencesSkill(node: Node, ids: ReadonlySet<string>): boolean {
  return (
    (node.type === "skill" && ids.has(node.skillId)) ||
    !!node.children?.some((child) => referencesSkill(child, ids))
  );
}
