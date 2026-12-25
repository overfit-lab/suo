import { memo, useEffect, type ReactNode, type RefObject } from "react";
import { Minus, Plus } from "lucide-react";
import { nodeKinds } from "./treeKinds";
import { TreeLegend } from "./TreeSymbols";
import { RadioMenu, IconButton } from "../components/Actions";
import { Button } from "../components/ui/button";
import {
  CARD_H,
  CARD_TEXT_CLIP,
  CARD_TITLE_CLIP,
  CARD_W,
} from "./treeGeometry";
import {
  isCardLayout,
  layouts,
  type treeLayout,
  type Direction,
  type Point,
} from "./treeLayout";
import { type TreeItem, type Model, ancestors } from "./treeModel";
import { CanvasNode } from "./TreeCanvasNode";
import { useTreeLayout } from "./useTreeLayout";
import { useTreeViewport } from "./useTreeViewport";

function ports(from: Point, to: Point, layout: Direction) {
  if (!isCardLayout(layout)) return { start: from, end: to };
  return {
    start: { x: from.x + CARD_W / 2, y: from.y },
    end: { x: to.x - CARD_W / 2, y: to.y },
  };
}

function edge(from: Point, to: Point, layout: Direction) {
  const { start, end } = ports(from, to, layout);
  const head = `M${start.x},${start.y}`;
  const tail = `${end.x},${end.y}`;
  if (layout === "force") return `${head} L${tail}`;
  const midX = (start.x + end.x) / 2;
  const midY = (start.y + end.y) / 2;
  return layout === "right"
    ? `${head} C${midX},${start.y} ${midX},${end.y} ${tail}`
    : `${head} C${start.x},${midY} ${end.x},${midY} ${tail}`;
}

function orderBadge(from: Point, to: Point, layout: Direction) {
  const { start, end } = ports(from, to, layout);
  if (layout === "right") return { x: end.x - 18, y: end.y };
  if (layout === "down" || layout === "up") {
    return { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  }
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const t = 0.5 + (12 * dy) / (dx * dx + dy * dy || 1);
  return { x: start.x + dx * t, y: start.y + dy * t };
}

export type TreeDisplay = {
  root: TreeItem;
  model: Model;
  active: string;
  select: (item: TreeItem) => void;
  toggle: (id: string) => void;
  signal: Map<string, string>;
  simulating?: boolean;
  addChild?: (item: TreeItem) => void;
};

const Graph = memo(function Graph({
  root,
  model,
  active,
  select,
  toggle,
  signal,
  simulating,
  addChild,
  direction,
  layout,
  anchor,
  reveal,
}: TreeDisplay & {
  direction: Direction;
  layout: ReturnType<typeof treeLayout>;
  anchor: RefObject<string>;
  reveal: (id: string) => void;
}) {
  const card = isCardLayout(direction);
  const trail = ancestors(model, active);
  const lines: ReactNode[] = [];
  const atoms: ReactNode[] = [];
  function visit(item: TreeItem) {
    const point = layout.nodes.get(item.id)!;
    const parent = point.parent && layout.nodes.get(point.parent);
    const status = signal.get(item.id);
    const dimmed = simulating && !status && !trail.has(item.id);
    if (parent) {
      const badge = item.order ? orderBadge(parent, point, direction) : null;
      lines.push(
        <g
          key={item.id}
          data-signal={status}
          data-trail={trail.has(item.id)}
          data-dimmed={dimmed || undefined}
        >
          <path d={edge(parent, point, direction)} />
          {badge && (
            <g className="bt-edge-order" transform={`translate(${badge.x},${badge.y})`}>
              <circle r="8.5" />
              <text textAnchor="middle" dominantBaseline="central">
                {item.order}
              </text>
            </g>
          )}
        </g>,
      );
    }
    atoms.push(
      <g
        key={item.id}
        className={card ? "bt-atom bt-card-node" : "bt-atom"}
        data-suo-tree-tone={nodeKinds[item.type].tone}
        transform={`translate(${point.x},${point.y})`}
        data-root={item.group === "root" || undefined}
        data-on={active === item.id}
        data-preview={item.preview}
        data-match={item.match}
        data-signal={status}
        data-folded={!!item.folded}
        data-muted={item.enabled === false}
        data-dimmed={dimmed || undefined}
      >
        <CanvasNode
          item={item}
          direction={direction}
          card={card}
          selected={active === item.id}
          select={select}
          reveal={reveal}
          toggle={toggle}
          addChild={addChild}
          anchor={anchor}
        />
      </g>,
    );
    item.children?.forEach(visit);
  }
  visit(root);
  return (
    <>
      <g className="bt-lines">{lines}</g>
      {atoms}
    </>
  );
});

export function BehaviorCanvas({
  svg,
  direction,
  orient,
  resetKey,
  collapsed,
  foldAll,
  background,
  viewportRef,
  ...display
}: TreeDisplay & {
  svg: RefObject<SVGSVGElement | null>;
  direction: Direction;
  orient: (next: Direction) => void;
  resetKey: string;
  collapsed: boolean;
  foldAll: () => void;
  background: () => void;
  viewportRef?: RefObject<{ zoom: (f: number) => void; reset: () => void } | null>;
}) {
  const { root, active, model } = display;
  const { layout, gestures, dragging } = useTreeLayout(root, direction);
  const { view, handlers, anchor, zoom, reset, reveal } = useTreeViewport(
    svg,
    layout,
    resetKey,
    active,
    background,
  );
  useEffect(() => {
    if (!viewportRef) return;
    viewportRef.current = { zoom, reset };
    return () => {
      viewportRef.current = null;
    };
  }, [viewportRef, zoom, reset]);
  return (
    <div
      className="bt-stage"
      data-dragging={dragging || undefined}
      {...gestures(view.scale)}
    >
      <svg ref={svg} role="group" aria-label="行为树画布" {...handlers}>
        <g transform={`translate(${view.x},${view.y}) scale(${view.scale})`}>
          <Graph
            {...display}
            direction={direction}
            layout={layout}
            anchor={anchor}
            reveal={reveal}
          />
        </g>
        <defs>
          <clipPath id="bt-card-text-clip">
            <rect
              x={CARD_TEXT_CLIP.x}
              y={CARD_TEXT_CLIP.y}
              width={CARD_TEXT_CLIP.width}
              height={CARD_TEXT_CLIP.height}
            />
          </clipPath>
          <clipPath id="bt-card-title-clip">
            <rect
              x={CARD_TITLE_CLIP.x}
              y={CARD_TITLE_CLIP.y}
              width={CARD_TITLE_CLIP.width}
              height={CARD_TITLE_CLIP.height}
            />
          </clipPath>
        </defs>
      </svg>
      <div className="bt-hud" aria-label="树统计">
        <span>{model.total} 节点</span>
        {!!model.customCount && <span>{model.customCount} 自定义</span>}
        {!!model.uses && <span>{model.uses} 次触发</span>}
      </div>
      <TreeLegend />
      <div className="bt-zoom" role="group" aria-label="画布视图">
        <RadioMenu
          label="布局方式"
          value={direction}
          align="end"
          options={Object.entries(layouts).map(([value, label]) => ({
            value,
            label,
          }))}
          change={(next) => orient(next as Direction)}
        >
          <Button variant="ghost" size="xs">
            {layouts[direction]}
          </Button>
        </RadioMenu>
        <span className="bt-dock-sep" aria-hidden="true" />
        <Button
          size="xs"
          variant="ghost"
          aria-label={collapsed ? "展开全部" : "收拢全部"}
          onClick={foldAll}
        >
          {collapsed ? "展开" : "收拢"}
        </Button>
        <span className="bt-dock-sep" aria-hidden="true" />
        <IconButton size="icon-xs" label="缩小" onClick={() => zoom(0.83)}>
          <Minus />
        </IconButton>
        <Button
          size="xs"
          variant="ghost"
          title="重置为 100%"
          onClick={() => zoom(1 / view.scale)}
        >
          {Math.round(view.scale * 100)}%
        </Button>
        <IconButton size="icon-xs" label="放大" onClick={() => zoom(1.2)}>
          <Plus />
        </IconButton>
        <Button size="xs" variant="ghost" onClick={reset}>
          适配
        </Button>
      </div>
    </div>
  );
}
