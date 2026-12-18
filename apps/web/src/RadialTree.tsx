import { useTreeGestures } from "./useTreeGestures";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  Clock3,
  GitFork,
  Layers,
  ShieldCheck,
  Workflow,
  Maximize,
  Plus,
  Minus,
  FoldVertical,
  UnfoldVertical,
} from "lucide-react";
import type { Branch, TreeView } from "./TreeBrowser";
import type { Draft } from "./treeDraft";
import { kinds } from "./TreeNodes";
import { IconButton } from "./components/Actions";
import { radialLayout, type Limb, type Placement } from "./treeLayout";

export const groups = {
  safety: [ShieldCheck, "决定哪些操作需要你的批准", "#bd7935"],
  context_assembly: [Layers, "选择回复时用到的资料", "#487dbb"],
  dispatch: [
    GitFork,
    "按顺序匹配规则，第一条匹配的规则负责处理消息。",
    "#238572",
  ],
  self_maintenance: [Clock3, "处理到期事项和操作结果", "#8767bb"],
  custom: [Workflow, "自定义分支", "#b56183"],
} as const;
type MapNode = Omit<Limb, "children"> & {
  children?: MapNode[];
  branch?: Branch;
  enabled?: boolean;
  path?: number[];
};
function sector(branch: Branch, expanded: boolean): MapNode {
  const { id, title } = branch;
  const group = {
    id,
    title,
    branch,
    enabled: branch.kind === "builtin" || branch.enabled,
  };
  if (!expanded) return group;
  if (branch.kind === "builtin")
    return {
      ...group,
      children: branch.children.map(({ id, title, enabled }) => ({
        id,
        title,
        enabled,
        branch,
      })),
    };
  const { root } = (branch.rule as unknown as Draft).spec;
  return {
    ...group,
    children: (root.children ?? [root]).map((node, i) => ({
      id: id + ":" + i,
      title: kinds[node.type][0],
      branch,
      enabled: branch.enabled,
      path: root.children ? [i] : [],
    })),
  };
}
function edge(parent: Placement, child: Placement) {
  const from =
    child.level === 1 ? parent : { x: parent.x * 1.42, y: parent.y * 1.42 };
  return `M ${parent.x} ${parent.y} C ${from.x} ${from.y} ${child.x * 0.8} ${child.y * 0.8} ${child.x} ${child.y}`;
}
export function RadialTree({
  branches,
  view,
  active,
  open,
}: {
  branches: Branch[];
  view: TreeView;
  active: string;
  open: (draft: Draft, path?: number[]) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [{ width, height }, size] = useState({ width: 780, height: 600 });
  const anchor = useRef<Placement>(null);
  useLayoutEffect(() => {
    const el = stage.current!;
    const resize = new ResizeObserver(() => {
      if (el.clientWidth) {
        size({ width: el.clientWidth, height: el.clientHeight });
      }
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  const compact = width < 550;
  const tree: MapNode = {
    id: "root",
    title: "梭",
    children: branches.map((b) => sector(b, view.visible(b.id, compact))),
  };
  const entries = [
    tree,
    ...tree.children!.flatMap((b) => [b, ...(b.children || [])]),
  ];
  const layout = radialLayout(tree, width / height);
  const fit = Math.min(1.28, width / layout.width, height / layout.height);
  const camera = view.camera ?? { x: 0, y: 0, scale: fit };
  const { scale, x, y } = camera;
  const { zoom, events } = useTreeGestures(stage, camera, fit, view.move);
  const anyOpen = tree.children!.some((n) => n.children?.length);
  useLayoutEffect(() => {
    const old = anchor.current;
    if (!old) return;
    const next = layout.nodes.get(old.id);
    anchor.current = null;
    if (next)
      view.move({
        scale,
        x: x + (old.x - next.x) * scale,
        y: y + (old.y - next.y) * scale,
      });
  });
  function choose(node: MapNode) {
    const b = node.branch;
    if (node.path && b?.kind === "custom") {
      open(b.rule as unknown as Draft, node.path);
      return;
    }
    if (
      b &&
      b.id === node.id &&
      (active === node.id || !view.visible(node.id, compact))
    ) {
      if (view.camera) anchor.current = layout.nodes.get(node.id)!;
      view.toggle(node.id, compact);
    }
    view.select(node.id);
  }
  return (
    <div className="map-stage">
      <div
        className="map-viewport"
        ref={stage}
        role="group"
        aria-label="行为树画布"
        tabIndex={0}
        {...events}
        onKeyDown={(e) => {
          const arrows: Record<string, number[]> = {
            ArrowLeft: [48, 0],
            ArrowRight: [-48, 0],
            ArrowUp: [0, 48],
            ArrowDown: [0, -48],
          };
          const delta = arrows[e.key];
          if (delta) {
            e.preventDefault();
            view.move({ x: x + delta[0], y: y + delta[1], scale });
          }
          if (e.key === "+" || e.key === "=") zoom(1.2);
          if (e.key === "-") zoom(1 / 1.2);
          if (e.key === "0") view.move(undefined);
        }}
      >
        <div
          className="map-world"
          style={{ transform: `translate(${x}px,${y}px) scale(${scale})` }}
        >
          <svg className="map-links" overflow="visible" aria-hidden="true">
            {[1, 2].map(
              (n) =>
                (n === 1 || anyOpen) && (
                  <ellipse
                    key={n}
                    rx={layout.rx * n}
                    ry={layout.ry * n}
                    stroke="var(--control-line)"
                    strokeDasharray="3 6"
                    opacity=".48"
                  />
                ),
            )}
            {entries.slice(1).map(({ id, branch: b, enabled }) => {
              const node = layout.nodes.get(id)!;
              const color = groups[b?.kind === "builtin" ? b.id : "custom"][2];
              return (
                <path
                  key={id}
                  d={edge(layout.nodes.get(node.parent!)!, node)}
                  stroke={color}
                  strokeWidth={node.level === 1 ? 2.5 : 1.6}
                  opacity={enabled ? (node.level === 1 ? 0.8 : 0.52) : 0.3}
                  strokeDasharray={!enabled ? "4 4" : undefined}
                />
              );
            })}
          </svg>
          {entries.map((node) => {
            const point = layout.nodes.get(node.id)!;
            const b = node.branch;
            const [Icon, , tone] =
              groups[b?.kind === "builtin" ? b.id : "custom"];
            return (
              <button
                key={node.id}
                className="map-node"
                data-depth={point.level}
                data-disabled={node.enabled === false}
                aria-label={point.level ? node.title : "梭 · 根节点"}
                title={node.title}
                aria-pressed={active === node.id}
                aria-expanded={point.level === 1 ? !!node.children : undefined}
                style={
                  {
                    "--tone": tone,
                    left: point.x,
                    top: point.y,
                    width: point.width,
                  } as CSSProperties
                }
                onFocus={(event) => {
                  if (!event.currentTarget.matches(":focus-visible")) return;
                  const el = stage.current!;
                  el.scrollLeft = el.scrollTop = 0;
                  if (
                    Math.abs(x + point.x * scale) + (point.width * scale) / 2 >
                      width / 2 ||
                    Math.abs(y + point.y * scale) + (point.height * scale) / 2 >
                      height / 2
                  )
                    view.move({
                      x: -point.x * scale,
                      y: -point.y * scale,
                      scale,
                    });
                }}
                onClick={() => choose(node)}
              >
                {point.level === 0 ? (
                  <img src="/mark.svg" width="30" alt="" />
                ) : point.level === 1 ? (
                  <span>
                    <Icon />
                    {!node.children && <Plus />}
                  </span>
                ) : (
                  <span />
                )}
                <b>{node.title}</b>
              </button>
            );
          })}
        </div>
      </div>
      <div className="map-tools">
        <IconButton label="缩小" onClick={() => zoom(1 / 1.2)}>
          <Minus />
        </IconButton>
        <output>{Math.round(scale * 100)}%</output>
        <IconButton label="放大" onClick={() => zoom(1.2)}>
          <Plus />
        </IconButton>
        <IconButton label="适应画布" onClick={() => view.move(undefined)}>
          <Maximize />
        </IconButton>
        {!view.search && (
          <IconButton
            label={anyOpen ? "收起全部" : "展开全部"}
            onClick={() => view.foldAll(anyOpen)}
          >
            {anyOpen ? <FoldVertical /> : <UnfoldVertical />}
          </IconButton>
        )}
      </div>
    </div>
  );
}
