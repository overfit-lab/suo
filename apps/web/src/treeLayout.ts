export type Limb = { id: string; title: string; children?: Limb[] };
export type Point = { x: number; y: number };
export type Placement = Point & {
  id: string;
  parent?: string;
  level: number;
  width: number;
  height: number;
  angle: number;
};

// Each subtree owns a contiguous sector. Recompute its angular demand from
// the horizontal labels after each pass, then space the rings to clear boxes.
export function radialLayout(root: Limb, aspect = 1.2) {
  const ratio = Math.max(0.86, Math.min(aspect, 1.55));
  const nodes = new Map<string, Placement>();
  const tau = Math.PI * 2;
  type Sector = { p: Placement; children: Sector[]; weight: number };
  function visit(node: Limb, level: number, parent?: string): Sector {
    const width =
      level === 0 ? 70 : Math.max(64, Math.min(node.title.length, 9) * 14 + 20);
    const p = {
      id: node.id,
      level,
      parent,
      x: 0,
      y: 0,
      width,
      height: level === 1 ? 76 : level === 0 ? 70 : 47,
      angle: 0,
    };
    nodes.set(node.id, p);
    const children =
      node.children?.map((child) => visit(child, level + 1, node.id)) || [];
    return { p, children, weight: 1 };
  }
  const tree = visit(root, 0);
  function measure({ p, children }: Sector): number {
    const span =
      ((p.width + 12) * Math.abs(Math.sin(p.angle))) / ratio +
      (p.height + 12) * Math.abs(Math.cos(p.angle));
    return Math.max(
      p.level ? span / p.level : 0,
      children.reduce((sum, child) => sum + (child.weight = measure(child)), 0),
    );
  }
  function place({ p, children }: Sector, start: number, arc: number) {
    p.angle = start + arc / 2;
    p.x = p.level * ratio * Math.cos(p.angle);
    p.y = p.level * Math.sin(p.angle);
    const total = children.reduce((sum, c) => sum + c.weight, 0);
    for (const child of children) {
      const slice = (arc * child.weight) / total;
      place(child, start, slice);
      start += slice;
    }
  }
  for (let i = 0; i < 6; i++) {
    measure(tree);
    place(tree, -Math.PI / 2, tau);
  }
  let radius = 126;
  const all = [...nodes.values()];
  for (let i = 0; i < all.length; i++) {
    const a = all[i];
    for (let j = i + 1; j < all.length; j++) {
      const b = all[j];
      const horizontal = ((a.width + b.width) / 2 + 10) / Math.abs(a.x - b.x);
      const vertical = ((a.height + b.height) / 2 + 10) / Math.abs(a.y - b.y);
      radius = Math.max(radius, Math.min(horizontal, vertical));
    }
  }
  let width = 0,
    height = 0;
  for (const p of all) {
    p.x *= radius;
    p.y *= radius;
    width = Math.max(width, 2 * Math.abs(p.x) + p.width);
    height = Math.max(height, 2 * Math.abs(p.y) + p.height);
  }
  return {
    nodes,
    width: width + 36,
    height: height + 36,
    rx: radius * ratio,
    ry: radius,
  };
}
export type Camera = Point & { scale: number };
export function zoomAt(view: Camera, scale: number, point: Point): Camera {
  const ratio = scale / view.scale;
  return {
    scale,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  };
}
