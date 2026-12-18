import {
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type RefObject,
} from "react";
import { zoomAt, type Point, type Camera } from "./treeLayout";

function gesture(points: Point[]) {
  const [a, b] = points;
  if (!b) return { center: a, distance: 0 };
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
}
export function useTreeGestures(
  stage: RefObject<HTMLDivElement | null>,
  camera: Camera,
  fit: number,
  move: (camera: Camera | undefined) => void,
) {
  const pointers = useRef(new Map<number, Point>());
  const clamp = (scale: number) =>
    Math.max(Math.min(fit, 0.35), Math.min(3, scale));
  const zoom = (ratio: number, point = { x: 0, y: 0 }) =>
    move(zoomAt(camera, clamp(camera.scale * ratio), point));
  function local(event: { clientX: number; clientY: number }) {
    const bounds = stage.current!.getBoundingClientRect();
    return {
      x: event.clientX - bounds.left - bounds.width / 2,
      y: event.clientY - bounds.top - bounds.height / 2,
    };
  }
  useLayoutEffect(() => {
    const el = stage.current!;
    const wheel = (event: WheelEvent) => {
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !el.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      zoom(Math.exp(-event.deltaY / 500), local(event));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (
      event.button !== 0 ||
      pointers.current.size >= 2 ||
      (event.target as Element).closest("button")
    )
      return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, local(event));
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const before = gesture([...pointers.current.values()]);
    pointers.current.set(event.pointerId, local(event));
    const after = gesture([...pointers.current.values()]);
    const scale = before.distance
      ? clamp((camera.scale * after.distance) / before.distance)
      : camera.scale;
    const at = zoomAt(camera, scale, before.center);
    move({
      scale,
      x: at.x + after.center.x - before.center.x,
      y: at.y + after.center.y - before.center.y,
    });
  }
  function onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
  }
  return {
    zoom,
    events: { onPointerDown, onPointerMove, onLostPointerCapture },
  };
}
