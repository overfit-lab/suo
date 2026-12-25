import { bindDrag, dragThreshold } from "@ui-sdk/core";
import {
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
} from "react";
import { treeSimulation } from "./treeForces";
import {
  frameTree,
  treeLayout,
  type Direction,
  type Point,
} from "./treeLayout";
import type { TreeItem } from "./treeModel";

function sameBranches(a: TreeItem, b: TreeItem): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.type !== b.type ||
    a.children?.length !== b.children?.length
  )
    return false;
  return (
    a.children?.every((child, i) => sameBranches(child, b.children![i])) ?? true
  );
}

const steps: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

function arrange(root: TreeItem, direction: Direction) {
  return {
    root,
    direction,
    layout: treeLayout(root, direction),
    dragging: false,
  };
}

type Graph = ReturnType<typeof arrange>;
function motion(graph: Graph, id: string, place: (next: Graph) => void) {
  const source = graph.layout.nodes.get(id)!;
  const simulation = treeSimulation(graph.layout.nodes);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let frame = 0;
  const cancel = () => cancelAnimationFrame(frame);
  function relax(pin?: Point & { id: string }) {
    cancel();
    const frames = 24;
    let remaining = frames;
    function update() {
      const heat = remaining / frames;
      simulation.step(heat, pin);
      simulation.step(heat, pin);
      remaining--;
      if (!reduced && remaining > 0) frame = requestAnimationFrame(update);
      else if (!pin) simulation.settle(reduced ? remaining * 2 : 0);
      place({
        ...graph,
        dragging: !!pin,
        layout: frameTree(simulation.positions()),
      });
    }
    update();
  }
  return {
    cancel,
    offset(dx: number, dy: number) {
      relax({ id, x: source.x + dx, y: source.y + dy });
    },
    finish(canceled: boolean) {
      if (canceled) {
        cancel();
        place(graph);
      } else relax();
    },
  };
}

export function useTreeLayout(root: TreeItem, direction: Direction) {
  const [graph, place] = useState(() => arrange(root, direction));
  const stop = useRef<() => void>(null);
  const unbind = useRef<() => void>(null);
  const needsArrange =
    direction !== graph.direction || !sameBranches(graph.root, root);
  useLayoutEffect(() => {
    if (needsArrange) place(arrange(root, direction));
  }, [needsArrange, root, direction]);
  useLayoutEffect(
    () => () => {
      unbind.current?.();
      stop.current?.();
    },
    [graph.root, graph.direction],
  );
  function start(id: string) {
    stop.current?.();
    const movement = motion(graph, id, place);
    stop.current = movement.cancel;
    return movement;
  }
  function gestures(scale: number) {
    if (direction !== "force") return;
    return {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        const id = (event.target as Element)
          .closest("[data-suo-node]")
          ?.getAttribute("data-suo-node");
        if (!id) return;
        const { clientX, clientY } = event;
        let movement: ReturnType<typeof motion> | undefined;
        unbind.current?.();
        unbind.current = bindDrag(event.currentTarget, event.nativeEvent, {
          threshold: dragThreshold,
          cancelOnEscape: true,
          onStart: () => {
            movement = start(id);
          },
          onMove: ({ x, y }) =>
            movement?.offset((x - clientX) / scale, (y - clientY) / scale),
          onEnd: (_, canceled) => movement?.finish(canceled),
        });
      },
      onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const id = (event.target as Element).getAttribute("data-suo-node");
        const delta = steps[event.key];
        if (!id || !event.shiftKey || !delta || graph.dragging) return;
        event.preventDefault();
        const movement = start(id);
        movement.offset((32 * delta.x) / scale, (32 * delta.y) / scale);
        movement.finish(false);
      },
    };
  }
  return { layout: graph.layout, gestures, dragging: graph.dragging };
}
