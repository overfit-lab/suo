import type { Placement, Point } from "./treeLayout.ts";

type Particle = Placement & {
  vx: number;
  vy: number;
  mass: number;
};
type Pin = Point & { id: string };

// Include the caption and the whole pointer target when keeping nodes apart.
export const forceBounds = { width: 122, height: 94 };
const spacingX = forceBounds.width + 8;
const spacingY = forceBounds.height + 5;
const range = 560;

// Evaluate nearby pairs once, stopping the sweep beyond the interaction range.
function neighbors(
  sorted: Particle[],
  range: number,
  apply: (a: Particle, b: Particle, dx: number, dy: number) => void,
) {
  sorted.sort((a, b) => a.x - b.x);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      const dx = b.x - a.x;
      if (dx >= range) break;
      const dy = b.y - a.y;
      if (Math.abs(dy) < range) apply(a, b, dx, dy);
    }
  }
}

function push(a: Particle, b: Particle, x: number, y: number) {
  a.vx -= x / a.mass;
  a.vy -= y / a.mass;
  b.vx += x / b.mass;
  b.vy += y / b.mass;
}

function repel(a: Particle, b: Particle, dx: number, dy: number) {
  if (a.parent === b.id || b.parent === a.id) return;
  const d2 = dx * dx + dy * dy;
  if (d2 >= range * range) return;
  const distance = Math.sqrt(d2) || 1;
  const force = 60000 * (1 / Math.max(1600, d2) - 1 / (range * range));
  push(a, b, (dx * force) / distance, (dy * force) / distance);
}

// Push a node away from the interior of a link. Share the reaction between
// the two endpoints according to the closest point on the segment.
function clearLink(
  sorted: Particle[],
  parent: Particle,
  child: Particle,
  length: number,
) {
  const gap = forceBounds.width / 2;
  const low = Math.min(parent.x, child.x) - gap;
  const high = Math.max(parent.x, child.x) + gap;
  let first = 0,
    end = sorted.length;
  while (first < end) {
    const mid = (first + end) >>> 1;
    if (sorted[mid].x < low) first = mid + 1;
    else end = mid;
  }
  const ux = (child.x - parent.x) / length,
    uy = (child.y - parent.y) / length;
  for (let i = first; i < sorted.length && sorted[i].x <= high; i++) {
    const node = sorted[i];
    if (node === parent || node === child) continue;
    const x = node.x - parent.x,
      y = node.y - parent.y;
    const t = (x * ux + y * uy) / length;
    if (t <= 0 || t >= 1) continue;
    const distance = y * ux - x * uy;
    if (Math.abs(distance) >= gap) continue;
    const force = ((Math.sign(distance) || 1) * gap - distance) * 0.28;
    push(parent, node, -uy * force * (1 - t), ux * force * (1 - t));
    push(child, node, -uy * force * t, ux * force * t);
  }
}

function separate(particles: Particle[], pin?: Pin) {
  let overlap = false;
  neighbors(particles, spacingX, (a, b, dx, dy) => {
    const x = spacingX - Math.abs(dx);
    const y = spacingY - Math.abs(dy);
    if (x < 0.01 || y < 0.01) return;
    overlap = true;
    const fraction =
      a.id === pin?.id ? 0 : b.id === pin?.id ? 1 : b.mass / (a.mass + b.mass);
    const axis = x * spacingY < y * spacingX ? "x" : "y";
    const shift =
      1.15 *
      (axis === "x" ? x * (Math.sign(dx) || 1) : y * (Math.sign(dy) || 1));
    a[axis] -= fraction * shift;
    b[axis] += (1 - fraction) * shift;
  });
  return overlap;
}

export function treeSimulation(nodes: ReadonlyMap<string, Placement>) {
  const particles = new Map<string, Particle>();
  for (const [id, node] of nodes)
    particles.set(id, { ...node, vx: 0, vy: 0, mass: 1 });
  const sorted = [...particles.values()];
  const links: { parent: Particle; child: Particle }[] = [];
  for (const child of sorted) {
    if (!child.parent) continue;
    const parent = particles.get(child.parent)!;
    parent.mass += 0.5;
    links.push({ parent, child });
  }
  function step(heat: number, pin?: Pin) {
    if (pin) Object.assign(particles.get(pin.id)!, pin);
    neighbors(sorted, range, repel);
    for (const { parent, child } of links) {
      const dx = child.x - parent.x,
        dy = child.y - parent.y;
      const distance = Math.sqrt(dx * dx + dy * dy) || 1;
      clearLink(sorted, parent, child, distance);
      const rest = 128 + 38 * Math.sqrt(child.mass - 1);
      const tension = ((rest - distance) * 0.16) / distance;
      push(parent, child, dx * tension, dy * tension);
    }
    for (const node of sorted) {
      if (node.id === pin?.id) {
        node.vx = node.vy = 0;
        continue;
      }
      const speed = Math.sqrt(node.vx ** 2 + node.vy ** 2);
      const damping = Math.min(0.68, 32 / speed);
      node.vx *= damping;
      node.vy *= damping;
      node.x += node.vx * heat;
      node.y += node.vy * heat;
    }
    separate(sorted, pin);
  }
  function settle(ticks = 90) {
    for (let i = 0; i < ticks; i++) step(1 - i / ticks);
    for (let pass = 0; pass < 12; pass++) if (!separate(sorted)) return;
    // Dense fans can still have residual overlap after cooling. Project each
    // row past its left neighbors without changing the order along that row.
    sorted.sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i];
      for (let j = 0; j < i; j++) {
        const b = sorted[j];
        if (Math.abs(a.y - b.y) < forceBounds.height + 1)
          a.x = Math.max(a.x, b.x + forceBounds.width + 1);
      }
    }
  }
  function positions() {
    const result = new Map<string, Placement>();
    for (const [id, { parent, x, y, width, height }] of particles)
      result.set(id, { id, parent, x, y, width, height });
    return result;
  }
  return { step, settle, positions };
}
