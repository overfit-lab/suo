import assert from "node:assert/strict";
import { test } from "node:test";
import { treeLayout, type Placement } from "../apps/web/src/tree/treeLayout.ts";
import { treeSimulation, forceBounds } from "../apps/web/src/tree/treeForces.ts";

function distance(
  nodes: Map<string, Placement>,
  first: string,
  second: string,
) {
  const a = nodes.get(first)!,
    b = nodes.get(second)!;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function separated(nodes: Map<string, Placement>) {
  for (const a of nodes.values()) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
    for (const b of nodes.values()) {
      if (a.id >= b.id) continue;
      assert.ok(
        Math.abs(a.x - b.x) > (a.width + b.width) / 2 ||
          Math.abs(a.y - b.y) > (a.height + b.height) / 2,
        `${a.id} overlaps ${b.id}`,
      );
    }
  }
}

test("a stretched connection pulls together while nearby unconnected nodes move apart", () => {
  function move(linked: boolean) {
    const before = new Map([
      ["a", { id: "a", x: 0, y: 0, ...forceBounds }],
      [
        "b",
        {
          id: "b",
          x: 240,
          y: 0,
          parent: linked ? "a" : undefined,
          ...forceBounds,
        },
      ],
    ]);
    const simulation = treeSimulation(before);
    simulation.step(1);
    return (
      distance(simulation.positions(), "a", "b") - distance(before, "a", "b")
    );
  }
  assert.ok(move(true) < 0);
  assert.ok(move(false) > 0);
});

test("a dragged node stays under the pointer, attracts its branch and keeps the same children", () => {
  const root = {
    id: "root",
    children: [{ id: "branch", children: [{ id: "leaf" }] }],
  };
  const { nodes } = treeLayout(root, "force");
  const old = nodes.get("branch")!;
  const target = { id: old.id, x: old.x + 270, y: old.y };
  const simulation = treeSimulation(nodes);
  for (let i = 0; i < 12; i++) simulation.step(1, target);
  const held = simulation.positions();
  assert.equal(held.get("branch")!.x, target.x);
  assert.equal(held.get("branch")!.y, target.y);
  assert.ok(held.get("leaf")!.x > nodes.get("leaf")!.x);
  simulation.settle();
  const released = simulation.positions();
  assert.deepEqual(
    Array.from(released.values(), (node) => node.parent),
    [undefined, "root", "branch"],
  );
  separated(released);
});

test("siblings move clear of each other's connections when they start on the same line", () => {
  const nodes = new Map<string, Placement>();
  for (const [i, id] of ["root", "near", "far"].entries())
    nodes.set(id, {
      id,
      parent: i ? "root" : undefined,
      x: i * 140,
      y: 0,
      ...forceBounds,
    });
  const simulation = treeSimulation(nodes);
  simulation.settle();
  const placed = simulation.positions();
  const root = placed.get("root")!,
    near = placed.get("near")!,
    far = placed.get("far")!;
  const area =
    (near.x - root.x) * (far.y - root.y) - (near.y - root.y) * (far.x - root.x);
  assert.ok(Math.abs(area) / distance(placed, "root", "far") > near.width / 2);
  separated(placed);
});

test("the force and directional layouts are deterministic and separate dense sibling groups", () => {
  const root = {
    id: "root",
    children: [
      {
        id: "group",
        children: Array.from({ length: 127 }, (_, n) => ({ id: `item-${n}` })),
      },
    ],
  };
  for (const dir of ["force", "right", "down", "up"] as const) {
    const layout = treeLayout(root, dir);
    assert.deepEqual(layout, treeLayout(root, dir));
    assert.equal(layout.nodes.size, 129);
    separated(layout.nodes);
    for (const node of layout.nodes.values()) {
      assert.ok(
        Math.abs(node.x - layout.center.x) + node.width / 2 <= layout.width / 2,
      );
      assert.ok(
        Math.abs(node.y - layout.center.y) + node.height / 2 <= layout.height / 2,
      );
    }
  }
});
