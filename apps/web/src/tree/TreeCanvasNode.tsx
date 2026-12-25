import { memo, type KeyboardEvent, type RefObject } from "react";
import { LockKeyhole, Plus } from "lucide-react";
import { activityText } from "./treeActivity";
import { nodeKinds } from "./treeKinds";
import { ATOM_HIT, CARD_H, CARD_TEXT_X, CARD_W } from "./treeGeometry";
import type { Direction } from "./treeLayout";
import { acceptsChildren, isHardNode, type TreeItem } from "./treeModel";
import { TreeNodeIcon, TreeNodeShape } from "./TreeSymbols";

function activate(event: KeyboardEvent, run: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    run();
  }
}

function charUnits(char: string) {
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x7f) return /[A-ZMW@#%&]/.test(char) ? 0.72 : 0.56;
  return 1;
}

function clip(text: string, maxUnits: number) {
  const trimmed = text.trim();
  let used = 0;
  let out = "";
  for (const char of trimmed) {
    const units = charUnits(char);
    if (used + units > maxUnits) {
      let cut = out;
      while (cut && used + 0.8 > maxUnits) {
        const chars = Array.from(cut);
        const last = chars.pop()!;
        used -= charUnits(last);
        cut = chars.join("");
      }
      return cut.trimEnd() + "…";
    }
    used += units;
    out += char;
  }
  return trimmed;
}

function subtitleFor(item: TreeItem, kind: string) {
  if (item.enabled === false) return "已停用";
  const raw = item.folded
    ? `${kind} · 已折叠 ${item.folded} 项`
    : item.children?.length
      ? `${kind} · ${item.children.length} 项`
      : item.type === "condition" && item.detail
        ? item.detail
        : item.title !== kind
          ? kind
          : item.detail || kind;
  return clip(raw, 11.2);
}

export type CanvasNodeProps = {
  item: TreeItem;
  direction: Direction;
  card: boolean;
  selected: boolean;
  select: (item: TreeItem) => void;
  toggle: (id: string) => void;
  addChild?: (item: TreeItem) => void;
  anchor: RefObject<string>;
  reveal: (id: string) => void;
};

export const CanvasNode = memo(function CanvasNode({
  item,
  direction,
  card,
  selected,
  select,
  toggle: fold,
  addChild,
  anchor,
  reveal,
}: CanvasNodeProps) {
  function toggle() {
    anchor.current = item.id;
    fold(item.id);
  }
  const choose = () => select(item);
  const { category, name: kind } = nodeKinds[item.type];
  const foldable = !!item.parent && !!(item.folded || item.children?.length);
  const hard = isHardNode(item);
  const canAdd = !!addChild && acceptsChildren(item) && !item.folded;
  const stats = item.subtree
    ? `${item.subtree.total} 个节点 · ${item.subtree.uses} 次触发`
    : activityText(item.stats, category === "condition");
  const accessibleName = item.path?.length
    ? `${item.title} ${item.detail}`
    : item.title;
  const tooltip = `${item.title === kind ? kind : `${item.title} · ${kind}`}\n${item.detail}\n${stats}`;

  if (!card) {
    const radius = item.group === "root" ? 23 : category === "branch" ? 21 : 20;
    const above = direction === "up" && !item.folded && !item.children?.length;
    return (
      <>
        <g
          role="button"
          tabIndex={0}
          data-suo-node={item.id}
          aria-label={accessibleName}
          aria-description={kind}
          aria-pressed={selected}
          aria-expanded={foldable ? !item.folded : undefined}
          onClick={choose}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) reveal(item.id);
          }}
          onKeyDown={(event) => activate(event, choose)}
          onDoubleClick={foldable ? toggle : undefined}
        >
          <title>{tooltip}</title>
          <rect
            x={ATOM_HIT.x}
            y={ATOM_HIT.y}
            width={ATOM_HIT.width}
            height={ATOM_HIT.height}
            fill="transparent"
          />
          {(hard || item.folded) && <circle className="bt-ring" r={radius + 4} />}
          <TreeNodeShape category={category} radius={radius} />
          <TreeNodeIcon type={item.type} size={22} centered />
          {item.draft && <circle className="bt-draft" cx="-17" cy="-16" r="3.5" />}
          <text
            className="bt-caption"
            textAnchor="middle"
            y={above ? -radius - 12 : radius + 18}
          >
            {clip(item.title, 9)}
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

  const halfW = CARD_W / 2;
  const halfH = CARD_H / 2;
  const foldPos = `translate(${halfW + 1},${canAdd ? -11 : 0})`;
  const addPos = `translate(${halfW + 1},${foldable ? 12 : 0})`;

  return (
    <>
      <g
        role="button"
        tabIndex={0}
        data-suo-node={item.id}
        aria-label={accessibleName}
        aria-description={kind}
        aria-pressed={selected}
        aria-expanded={foldable ? !item.folded : undefined}
        onClick={choose}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) reveal(item.id);
        }}
        onKeyDown={(event) => activate(event, choose)}
        onDoubleClick={foldable ? toggle : undefined}
      >
        <title>{tooltip}</title>
        <rect
          className="bt-card-bg bt-core"
          x={-halfW}
          y={-halfH}
          width={CARD_W}
          height={CARD_H}
          rx="12"
        />
        <rect
          className="bt-card-accent"
          x={-halfW + 1}
          y={-halfH + 10}
          width="3.5"
          height={CARD_H - 20}
          rx="1.75"
        />
        <rect
          className="bt-card-icon-bg"
          x={-halfW + 13}
          y={-15}
          width="30"
          height="30"
          rx="8"
        />
        <g transform={`translate(${-halfW + 28}, 0)`}>
          <TreeNodeIcon type={item.type} size={16} centered />
        </g>
        <text
          className="bt-card-title"
          x={CARD_TEXT_X}
          y="-5"
          dominantBaseline="central"
          clipPath={
            hard || item.draft
              ? "url(#bt-card-title-clip)"
              : "url(#bt-card-text-clip)"
          }
        >
          {clip(item.title, hard || item.draft ? 8.8 : 9.8)}
        </text>
        <text
          className="bt-card-sub"
          x={CARD_TEXT_X}
          y="12"
          dominantBaseline="central"
          clipPath="url(#bt-card-text-clip)"
        >
          {subtitleFor(item, kind)}
        </text>
        {hard && (
          <g
            className="bt-card-lock"
            transform={`translate(${halfW - 18}, ${-halfH + 8})`}
            aria-hidden="true"
          >
            <LockKeyhole size={11} />
          </g>
        )}
        {item.draft && (
          <circle
            className="bt-draft"
            cx={halfW - 12}
            cy={-halfH + 12}
            r="3.5"
          />
        )}
      </g>
      {foldable && (
        <g
          className="bt-fold"
          role="button"
          tabIndex={0}
          aria-label={`${item.folded ? "展开" : "折叠"}${item.title}`}
          transform={foldPos}
          onClick={toggle}
          onKeyDown={(event) => activate(event, toggle)}
        >
          <rect x="-13" y="-9" width="26" height="18" rx="9" />
          <text textAnchor="middle" y="3.5">
            {item.folded ? `+${item.folded}` : "−"}
          </text>
        </g>
      )}
      {canAdd && (
        <g
          className="bt-add-port"
          role="button"
          tabIndex={0}
          aria-label={`在${item.title}下添加子节点`}
          transform={addPos}
          onClick={(event) => {
            event.stopPropagation();
            addChild(item);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            activate(event, () => addChild(item));
          }}
        >
          <circle r="9" />
          <Plus size={11} x={-5.5} y={-5.5} aria-hidden="true" />
        </g>
      )}
    </>
  );
});
