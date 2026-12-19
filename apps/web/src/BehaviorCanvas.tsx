import {
  memo,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useMemo,
} from "react";
import {
  Bell,
  Minus,
  Plus,
  ShieldCheck,
  Timer,
  MessageSquare,
  GitFork,
} from "lucide-react";
import { RadioMenu, IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { branches, kinds, modifiers } from "./TreeNodes";
import { activityText } from "./treeActivity";
import { layouts, treeLayout, type Direction, type Point } from "./treeLayout";
import { type TreeItem, type Model, ancestors } from "./treeModel";
import { useTreeViewport } from "./useTreeViewport";

function edge(from: Point, to: Point, layout: Direction) {
  const start = `M${from.x},${from.y}`;
  const end = `${to.x},${to.y}`;
  if (layout === "radial") return `${start} L${end}`;
  const midX = (to.x + from.x) / 2,
    midY = (to.y + from.y) / 2;
  return layout === "right"
    ? `${start} C${midX},${from.y} ${midX},${to.y} ${end}`
    : `${start} C${from.x},${midY} ${to.x},${midY} ${end}`;
}
function activate(event: KeyboardEvent, action: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    action();
  }
}
const symbols = {
  default_notice: Bell,
  native: ShieldCheck,
  mcp: ShieldCheck,
  expire: Timer,
  clarify: MessageSquare,
};
function Atom({
  item,
  above,
  selected,
  select,
  toggle,
  reveal,
}: {
  item: TreeItem;
  above: boolean;
  selected: boolean;
  select: () => void;
  toggle: () => void;
  reveal: () => void;
}) {
  const composite = branches.includes(item.type);
  const radius = item.group === "root" ? 23 : composite ? 21 : 20;
  const foldable = !!item.parent && !!(item.folded || item.children?.length);
  const Icon =
    symbols[item.type as keyof typeof symbols] ??
    kinds[item.type]?.[1] ??
    GitFork;
  const stats = item.subtree
    ? `${item.subtree.total} 个节点 · ${item.subtree.uses} 次触发`
    : activityText(item.stats, item.type === "condition");
  const name = item.path?.length ? `${item.title} ${item.detail}` : item.title;
  const label = Array.from(item.title);
  const caption =
    label.length > 9 ? label.slice(0, 8).join("") + "…" : item.title;
  return (
    <>
      <g
        role="button"
        tabIndex={0}
        aria-label={name}
        aria-pressed={selected}
        aria-expanded={foldable ? !item.folded : undefined}
        onClick={select}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) reveal();
        }}
        onKeyDown={(event) => activate(event, select)}
        onDoubleClick={foldable ? toggle : undefined}
      >
        <title>{`${item.title} · ${item.detail}\n${stats}`}</title>
        <rect x="-55" y="-46" width="110" height="94" fill="transparent" />
        {(item.entry?.locked || item.folded) && (
          <circle className="bt-ring" r={radius + 4} />
        )}
        {composite ? (
          <circle className="bt-core" r={radius} />
        ) : item.type === "condition" ? (
          <rect
            className="bt-core"
            x="-16"
            y="-16"
            width="32"
            height="32"
            rx="4"
            transform="rotate(45)"
          />
        ) : modifiers.includes(item.type) ? (
          <path className="bt-core" d="M-12 -19H12L23 0L12 19H-12L-23 0Z" />
        ) : (
          <rect
            className="bt-core"
            x="-20"
            y="-20"
            width="40"
            height="40"
            rx="12"
          />
        )}
        <Icon x={-10} y={-10} width={20} height={20} strokeWidth={1.7} />
        {item.draft && <circle cx="-17" cy="-16" r="3" fill="currentColor" />}
        <text
          className="bt-caption"
          textAnchor="middle"
          y={above ? -radius - 12 : radius + 18}
        >
          {caption}
        </text>
      </g>
      {foldable && (
        <g
          className="bt-fold"
          role="button"
          tabIndex={0}
          aria-label={`${item.folded ? "展开" : "折叠"}${item.title}`}
          transform={`translate(${radius + 4},${-radius + 2})`}
          onClick={toggle}
          onKeyDown={(event) => activate(event, toggle)}
        >
          <rect x="-13" y="-9" width="26" height="18" rx="8" />
          <text textAnchor="middle" y="3.5">
            {item.folded ? `+${item.folded}` : "−"}
          </text>
        </g>
      )}
    </>
  );
}

export type TreeDisplay = {
  root: TreeItem;
  model: Model;
  active: string;
  select: (item: TreeItem) => void;
  toggle: (id: string) => void;
  signal: Map<string, string>;
};
const Graph = memo(function Graph({
  root,
  model,
  active,
  select,
  toggle,
  signal,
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
  const trail = ancestors(model, active);
  const lines: ReactNode[] = [],
    atoms: ReactNode[] = [];
  function visit(item: TreeItem) {
    const point = layout.nodes.get(item.id)!;
    const parent = point.parent && layout.nodes.get(point.parent);
    const status = signal.get(item.id);
    if (parent) {
      lines.push(
        <g key={item.id} data-signal={status} data-trail={trail.has(item.id)}>
          <path d={edge(parent, point, direction)} />
          {item.order && (
            <text
              x={parent.x + (point.x - parent.x) * 0.36}
              y={parent.y + (point.y - parent.y) * 0.36 - 6}
            >
              {item.order}
            </text>
          )}
        </g>,
      );
    }
    atoms.push(
      <g
        key={item.id}
        className="bt-atom"
        transform={`translate(${point.x},${point.y})`}
        data-on={active === item.id}
        data-preview={item.preview}
        data-match={item.match}
        data-signal={status}
        data-folded={!!item.folded}
        data-muted={item.enabled === false}
      >
        <Atom
          item={item}
          selected={active === item.id}
          above={direction === "up" && !item.children?.length}
          select={() => select(item)}
          reveal={() => reveal(item.id)}
          toggle={() => {
            anchor.current = item.id;
            toggle(item.id);
          }}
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
  list,
  direction,
  orient,
  resetKey,
  collapsed,
  foldAll,
  background,
  ...display
}: TreeDisplay & {
  svg: RefObject<SVGSVGElement | null>;
  list: boolean;
  direction: Direction;
  orient: (next: Direction | "list") => void;
  resetKey: string;
  collapsed: boolean;
  foldAll: () => void;
  background: () => void;
}) {
  const { root, active, model } = display;
  const layout = useMemo(() => treeLayout(root, direction), [root, direction]);
  const { view, handlers, anchor, zoom, reset, reveal } = useTreeViewport(
    svg,
    layout,
    resetKey,
    active,
    background,
  );
  return (
    <div className="bt-stage">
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
      </svg>
      <div className="bt-hud" aria-label="树统计">
        <span>{model.total} 节点</span>
        {!!model.customCount && <span>{model.customCount} 自定义</span>}
        {!!model.uses && <span>{model.uses} 次触发</span>}
      </div>
      {!list && (
        <div className="bt-legend">
          <span>组合</span>
          <span>动作</span>
          <span>条件</span>
          <span>装饰</span>
        </div>
      )}
      <div className="bt-zoom" role="group" aria-label="画布视图">
        {!list && (
          <RadioMenu
            label="布局方式"
            value={direction}
            align="end"
            options={[
              ...Object.entries(layouts).map(([value, label]) => ({
                value,
                label,
              })),
              { value: "list", label: "列表大纲" },
            ]}
            change={(next) => orient(next as Direction | "list")}
          >
            <Button variant="ghost" size="xs">
              布局
            </Button>
          </RadioMenu>
        )}
        <Button
          size="xs"
          variant="ghost"
          aria-label={collapsed ? "展开全部" : "收拢全部"}
          onClick={foldAll}
        >
          {collapsed ? "展开" : "收拢"}
        </Button>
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
