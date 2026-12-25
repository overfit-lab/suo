import type { Node } from "../../../../packages/behavior/index.ts";
import { branches } from "../../../../packages/contracts/behavior.ts";

export function at(root: Node, path: number[]) {
  return path.reduce((parent, index) => parent.children![index], root);
}

export function setNode(root: Node, path: number[], node: Node): Node {
  if (!path.length) return node;
  const [index, ...rest] = path;
  const children = root.children!.slice();
  children[index] = setNode(children[index], rest, node);
  return { ...root, children };
}

export function prune(root: Node, path: number[]) {
  const cut = path.slice();
  while (cut.length && at(root, cut.slice(0, -1)).children!.length === 1)
    cut.pop();
  if (!cut.length) return null;
  const parent = cut.slice(0, -1);
  const copy = structuredClone(root);
  at(copy, parent).children!.splice(cut.at(-1)!, 1);
  return { root: copy, parent };
}

export function moveNode(
  root: Node,
  source: number[],
  target: number[],
  mode: "inside" | "before" | "after",
) {
  const parentPath = mode === "inside" ? target : target.slice(0, -1);
  if (
    !source.length ||
    (mode !== "inside" && !target.length) ||
    source.every((part, index) => target[index] === part)
  )
    return;
  const copy = structuredClone(root);
  const origin = at(copy, source.slice(0, -1));
  const parent = at(copy, parentPath);
  if (
    !branches.includes(parent.type) ||
    !branches.includes(origin.type) ||
    (origin !== parent && origin.children!.length === 1)
  )
    return;
  const destination = at(copy, target);
  const [item] = origin.children!.splice(source.at(-1)!, 1);
  const position =
    mode === "inside"
      ? parent.children!.length
      : parent.children!.indexOf(destination) + Number(mode === "after");
  if (origin === parent && position === source.at(-1)) return;
  parent.children!.splice(position, 0, item);
  const path = [...parentPath];
  const depth = source.length - 1;
  if (
    source.slice(0, -1).every((part, index) => path[index] === part) &&
    path[depth] > source[depth]
  )
    path[depth]--;
  return { root: copy, path: [...path, position] };
}
