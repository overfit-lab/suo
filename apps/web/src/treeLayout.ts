import { forceBounds, treeSimulation } from "./treeForces.ts";

type Limb = { id: string; type?: string; children?: Limb[] };
export type Point = { x: number; y: number };
export type Camera = Point & { scale: number };
export type Placement = Point & {
  id: string;
  parent?: string;
  width: number;
  height: number;
};

export const layouts = {
  right: "从左到右",
  down: "自上而下",
  up: "向上生长",
  force: "力导向",
};
export type Direction = keyof typeof layouts;
export const defaultLayout: Direction = "right";

export const CARD_W = 196;
export const CARD_H = 58;
const atomWidth = 112;
const atomHeight = 82;

export function isCardLayout(direction: Direction) {
  return direction === "right";
}

function radial(root: Limb) {
  const angles = new Map<Limb, number>();
  const weights = new Map<Limb, number>();
  let step = 0;
  function breadth(angle?: number) {
    return angle === undefined
      ? Math.hypot(atomWidth, atomHeight) / Math.SQRT2
      : atomWidth * Math.abs(Math.sin(angle)) +
          atomHeight * Math.abs(Math.cos(angle));
  }
  function measure(node: Limb, depth: number): number {
    const sum = (node.children ?? []).reduce(
      (total, child) => total + measure(child, depth + 1),
      0,
    );
    const weight = depth
      ? Math.max(sum, breadth(angles.get(node)) / depth)
      : sum;
    weights.set(node, weight);
    return weight;
  }
  function spread(
    node: Limb,
    depth: number,
    start: number,
    end: number,
  ): number {
    const children = node.children ?? [];
    const sum = children.reduce(
      (total, child) => total + weights.get(child)!,
      0,
    );
    let cursor = start;
    const centers = children.map((child) => {
      const from = cursor;
      cursor += ((end - start) * weights.get(child)!) / sum;
      return spread(child, depth + 1, from, cursor);
    });
    let angle = (start + end) / 2;
    if (depth && centers.length) {
      const margin = Math.min(
        (end - start) * 0.45,
        breadth(angle) / (2 * depth * step),
      );
      const center = (centers[0] + centers.at(-1)!) / 2;
      angle = Math.max(start + margin, Math.min(end - margin, center));
    }
    angles.set(node, angle);
    return angle;
  }
  for (let pass = 0; pass < 3; pass++) {
    step = Math.max(162, (measure(root, 0) * 1.18) / (2 * Math.PI));
    spread(root, 0, -Math.PI / 2, 1.5 * Math.PI);
  }
  const positions = new Map<string, Point>();
  step = Math.min(step, 162 + 10 * Math.sqrt(weights.size));
  function place(node: Limb, depth: number) {
    const angle = angles.get(node)!;
    positions.set(node.id, {
      x: depth * step * Math.cos(angle),
      y: depth * step * Math.sin(angle),
    });
    node.children?.forEach((child) => place(child, depth + 1));
  }
  place(root, 0);
  return positions;
}

type Offset = { node: Limb; across: number; forward: number };
type Contour = Map<number, number>;
type Subtree = {
  items: Offset[];
  left: Contour;
  right: Contour;
  depth: number;
};

function contour(items: Offset[], gap: number): Subtree {
  const left: Contour = new Map();
  const right: Contour = new Map();
  function stamp(
    across: number,
    forward: number,
    radius: number,
    padding: number,
  ) {
    const center = Math.round(forward / 40);
    for (let band = center - padding; band <= center + padding; band++) {
      left.set(band, Math.min(left.get(band) ?? Infinity, across - radius));
      right.set(band, Math.max(right.get(band) ?? -Infinity, across + radius));
    }
  }
  const lookup = new Map(items.map((item) => [item.node, item]));
  let depth = 0;
  for (const item of items) {
    depth = Math.max(depth, item.forward);
    stamp(item.across, item.forward, gap / 2, 2);
    for (const child of item.node.children ?? []) {
      const end = lookup.get(child)!;
      for (const fraction of [0.35, 0.65]) {
        stamp(
          item.across + (end.across - item.across) * fraction,
          item.forward + (end.forward - item.forward) * fraction,
          24,
          1,
        );
      }
    }
  }
  return { items, left, right, depth };
}

function pack(row: Subtree[], pad: number) {
  const edge: Contour = new Map();
  return row.map((tree) => {
    let offset = 0;
    for (const [band, low] of tree.left) {
      const high = edge.get(band);
      if (high !== undefined) offset = Math.max(offset, high - low + pad);
    }
    for (const [band, high] of tree.right)
      edge.set(band, Math.max(edge.get(band) ?? -Infinity, high + offset));
    return { tree, offset };
  });
}

function directional(root: Limb, direction: Direction) {
  const horizontal = direction === "right";
  const gap = horizontal ? CARD_H + 18 : atomWidth + 16;
  const step = horizontal ? CARD_W + 76 : atomHeight + 48;
  const pad = horizontal ? 10 : 12;
  function build(node: Limb): Subtree {
    const items: Offset[] = [{ node, across: 0, forward: 0 }];
    const trees = node.children?.map(build) ?? [];
    const rows = !horizontal && trees.length >= 10 ? 2 : 1;
    let forward = step;
    for (let row = 0; row < rows && trees.length; row++) {
      const slice = trees.splice(0, Math.ceil(trees.length / (rows - row)));
      const packed = pack(slice, pad);
      const firstAcross = packed[0].offset;
      const lastAcross = packed.at(-1)!.offset;
      const center = (firstAcross + lastAcross) / 2;
      for (const { tree, offset } of packed)
        for (const item of tree.items)
          items.push({
            node: item.node,
            across: item.across + offset - center,
            forward: item.forward + forward,
          });
      forward += Math.max(...slice.map((tree) => tree.depth)) + step;
    }
    return contour(items, gap);
  }
  const positions = new Map<string, Point>();
  for (const { node, across, forward } of build(root).items)
    positions.set(
      node.id,
      horizontal
        ? { x: forward, y: across }
        : { x: across, y: direction === "up" ? -forward : forward },
    );
  return positions;
}

export function frameTree(nodes: Map<string, Placement>) {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const point of nodes.values()) {
    left = Math.min(left, point.x - point.width / 2);
    right = Math.max(right, point.x + point.width / 2);
    top = Math.min(top, point.y - point.height / 2);
    bottom = Math.max(bottom, point.y + point.height / 2);
  }
  return {
    nodes,
    center: { x: (left + right) / 2, y: (top + bottom) / 2 },
    width: right - left + 96,
    height: bottom - top + 96,
  };
}

export function treeLayout(root: Limb, direction: Direction = defaultLayout) {
  const positions =
    direction === "force" ? radial(root) : directional(root, direction);
  const bounds =
    direction === "force"
      ? forceBounds
      : isCardLayout(direction)
        ? { width: CARD_W, height: CARD_H }
        : { width: atomWidth, height: atomHeight };
  const nodes = new Map<string, Placement>();
  function visit(node: Limb, parent?: string) {
    nodes.set(node.id, {
      ...positions.get(node.id)!,
      id: node.id,
      parent,
      ...bounds,
    });
    node.children?.forEach((child) => visit(child, node.id));
  }
  visit(root);
  if (direction !== "force") return frameTree(nodes);
  const simulation = treeSimulation(nodes);
  simulation.settle();
  return frameTree(simulation.positions());
}

export function zoomAt(view: Camera, scale: number, point: Point): Camera {
  const bounded = Math.min(3, Math.max(0.05, scale));
  const ratio = bounded / view.scale;
  return {
    scale: bounded,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  };
}

export function anchorAt(view: Camera, before: Point, after: Point): Camera {
  return {
    scale: view.scale,
    x: view.x + (before.x - after.x) * view.scale,
    y: view.y + (before.y - after.y) * view.scale,
  };
}
