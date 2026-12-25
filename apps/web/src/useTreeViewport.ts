import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  anchorAt,
  zoomAt,
  type Camera,
  type Point,
  type treeLayout,
} from "./treeLayout";

type Layout = ReturnType<typeof treeLayout>;
function center(svg: SVGSVGElement) {
  return { x: svg.clientWidth / 2, y: svg.clientHeight / 2 };
}
function fit(svg: SVGSVGElement, layout: Layout) {
  const point = center(svg);
  const scale = Math.min(
    1,
    (svg.clientWidth - 32) / layout.width,
    (svg.clientHeight - 68) / layout.height,
  );
  return anchorAt(
    { ...point, scale: Math.max(0.05, scale) },
    { x: 0, y: 0 },
    layout.center,
  );
}
function local(
  svg: SVGSVGElement,
  event: { clientX: number; clientY: number },
) {
  const rect = svg.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function gesture(pointers: Map<number, Point>) {
  const [first, second = first] = pointers.values();
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    span: Math.hypot(first.x - second.x, first.y - second.y),
  };
}

export function useTreeViewport(
  svg: RefObject<SVGSVGElement | null>,
  layout: Layout,
  resetKey: string,
  selected: string,
  background: () => void,
) {
  const [view, move] = useState<Camera>({ x: 0, y: 0, scale: 1 });
  const prior = useRef<Layout>(null);
  const focus = useRef(selected);
  const anchor = useRef("");
  const pointers = useRef(new Map<number, Point>()).current;
  const start = useRef<Point>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const reset = useCallback(() => {
    if (svg.current) move(fit(svg.current, layoutRef.current));
  }, [svg]);
  const zoom = useCallback(
    (factor: number, point?: Point) => {
      if (!svg.current) return;
      const target = point ?? center(svg.current);
      move((current) => zoomAt(current, current.scale * factor, target));
    },
    [svg],
  );
  useLayoutEffect(() => {
    const previous = prior.current;
    const id = anchor.current;
    const before = previous?.nodes.get(id);
    const after = layout.nodes.get(id);
    if (before && after) move((current) => anchorAt(current, before, after));
    else if (previous?.nodes.size !== layout.nodes.size) reset();
    prior.current = layout;
    anchor.current = "";
  }, [layout]);
  useLayoutEffect(() => {
    const element = svg.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1.14 : 0.88, local(element, event));
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [svg]);
  useLayoutEffect(() => {
    const element = svg.current!;
    reset();
    let width = element.clientWidth,
      height = element.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth && height === element.clientHeight)
        return;
      const resizingPanel = height === element.clientHeight && !!focus.current;
      const openingBelow =
        element.clientHeight < height &&
        element.clientWidth <= 660 &&
        focus.current;
      width = element.clientWidth;
      height = element.clientHeight;
      if (openingBelow) reveal(focus.current, true);
      else if (resizingPanel) reveal(focus.current);
      else move(fit(element, prior.current!));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [resetKey]);
  const reveal = useCallback(
    (id: string, magnify = false) => {
      const point = prior.current?.nodes.get(id);
      if (!point) return;
      const middle = center(svg.current!);
      move((current) => {
        const screenX = current.x + current.scale * point.x;
        const screenY = current.y + current.scale * point.y;
        if (
          !magnify &&
          Math.abs(screenX - middle.x) < middle.x - 42 &&
          Math.abs(screenY - middle.y) < middle.y - 58
        )
          return current;
        const scale = magnify ? Math.max(0.85, current.scale) : current.scale;
        return {
          scale,
          x: middle.x - point.x * scale,
          y: middle.y - point.y * scale,
        };
      });
    },
    [svg],
  );
  useLayoutEffect(() => {
    focus.current = selected;
    if (selected) reveal(selected);
  }, [selected, reveal]);
  function cancel(event: PointerEvent<SVGSVGElement>) {
    pointers.delete(event.pointerId);
    start.current = null;
  }
  const handlers = {
    onPointerDown(event: PointerEvent<SVGSVGElement>) {
      if (
        event.button !== 0 ||
        pointers.size >= 2 ||
        (event.target as Element).closest('[role="button"]')
      )
        return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const point = local(event.currentTarget, event);
      pointers.set(event.pointerId, point);
      start.current = pointers.size === 1 ? point : null;
    },
    onPointerMove(event: PointerEvent<SVGSVGElement>) {
      if (!pointers.has(event.pointerId)) return;
      const before = gesture(pointers);
      const point = local(event.currentTarget, event);
      if (
        start.current &&
        Math.hypot(point.x - start.current.x, point.y - start.current.y) <= 3
      )
        return;
      start.current = null;
      pointers.set(event.pointerId, point);
      const after = gesture(pointers);
      move((current) => {
        const next = before.span
          ? zoomAt(current, (current.scale * after.span) / before.span, before)
          : current;
        return {
          ...next,
          x: next.x + after.x - before.x,
          y: next.y + after.y - before.y,
        };
      });
    },
    onPointerUp(event: PointerEvent<SVGSVGElement>) {
      if (pointers.has(event.pointerId) && start.current) background();
      cancel(event);
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  };
  return { view, anchor, reset, zoom, reveal, handlers };
}
