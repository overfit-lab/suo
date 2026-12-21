import { Button } from "./components/ui/button";
import { useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ChevronUp, LockKeyhole } from "lucide-react";
import { nodeKinds } from "./treeKinds";
import { TreeNodeIcon } from "./TreeSymbols";
import { IconButton } from "./components/Actions";
import type { TreeDisplay } from "./BehaviorCanvas";
import { acceptsChildren, isHardNode, type TreeItem } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";

export function TreeOutline({
  root,
  model,
  active,
  select,
  toggle,
  signal,
  move,
  reorderEntry,
  disabled,
}: TreeDisplay & {
  move: TreeEditor["move"];
  reorderEntry: TreeEditor["reorderEntry"];
  disabled: boolean;
}) {
  const source = useRef<TreeItem>(null);
  const [over, highlight] = useState("");
  function end() {
    source.current = null;
    highlight("");
  }
  function row(item: TreeItem, depth: number): ReactNode {
    const foldable = !!(item.children?.length || item.folded);
    const kind = nodeKinds[item.type].name;
    const Arrow = item.folded ? ChevronRight : ChevronDown;
    const parent = model.byId.get(item.parent ?? "");
    const draftSiblings = parent?.children?.filter((child) => child.draft) ?? [];
    const draftIndex = draftSiblings.findIndex((node) => node.id === item.id);
    const entrySiblings = parent?.children?.filter((child) => child.entry) ?? [];
    const entryIndex = entrySiblings.findIndex((node) => node.id === item.id);
    const hard = isHardNode(item);
    const movableEntry = !!item.entry && !hard && !item.entry.lockedPosition;
    const canMoveUp =
      draftIndex > 0 ||
      (movableEntry &&
        entryIndex > 0 &&
        !isHardNode(entrySiblings[entryIndex - 1]) &&
        !entrySiblings[entryIndex - 1].entry?.lockedPosition);
    const canMoveDown =
      (draftIndex >= 0 && draftIndex < draftSiblings.length - 1) ||
      (movableEntry &&
        entryIndex >= 0 &&
        entryIndex < entrySiblings.length - 1 &&
        !isHardNode(entrySiblings[entryIndex + 1]) &&
        !entrySiblings[entryIndex + 1].entry?.lockedPosition);
    const reorder = canMoveUp || canMoveDown;
    const status = signal.get(item.id);
    return (
      <div
        key={item.id}
        className="bt-outline-branch"
        data-depth={depth}
        data-plane={depth === 1 ? item.id : undefined}
      >
        <div
          className="bt-row"
          data-suo-tree-tone={nodeKinds[item.type].tone}
          style={{
            gridTemplateColumns: `${16 + depth * 15}px minmax(0, 1fr) auto auto`,
          }}
          data-on={active === item.id}
          data-signal={status}
          data-muted={item.enabled === false || undefined}
          data-over={over === item.id}
          draggable={!disabled && !!item.draft}
          onDragStart={(event) => {
            source.current = item;
            event.dataTransfer.setData("text/plain", item.title);
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={end}
          onDragOver={(event) => {
            if (
              source.current &&
              source.current.id !== item.id &&
              (item.draft || item.group)
            ) {
              event.preventDefault();
              highlight(item.id);
            }
          }}
          onDragLeave={() => highlight("")}
          onDrop={(event) => {
            event.preventDefault();
            if (source.current) {
              const inside =
                item.group ||
                (source.current.path?.length && acceptsChildren(item));
              move(source.current, item, inside ? "inside" : "before");
            }
            end();
          }}
        >
          {foldable && item.parent && (
            <IconButton
              size="icon-xs"
              label={`${item.folded ? "展开" : "折叠"}${item.title}`}
              onClick={() => toggle(item.id)}
            >
              <Arrow />
            </IconButton>
          )}
          <button
            type="button"
            className="bt-pick"
            aria-pressed={item.id === active}
            aria-description={
              item.order ? `${kind} · 第 ${item.order} 项` : kind
            }
            title={`${kind} · ${item.detail}`}
            onClick={() => select(item)}
          >
            <TreeNodeIcon type={item.type} size={14} />
            <span className="truncate">{item.title}</span>
            <span className="bt-pick-meta">
              {status && (
                <span
                  className="bt-status-dot"
                  data-signal={status}
                  aria-hidden="true"
                />
              )}
              {item.enabled === false && <small>停用</small>}
              {hard && item.parent && (
                <LockKeyhole
                  size={11}
                  className="bt-row-lock"
                  aria-hidden="true"
                />
              )}
            </span>
          </button>
          {!disabled && reorder && (
            <span className="bt-move">
              {canMoveUp && (
                <IconButton
                  size="icon-xs"
                  label={`上移${item.title}`}
                  onClick={() =>
                    draftIndex > 0
                      ? move(item, draftSiblings[draftIndex - 1], "before")
                      : reorderEntry(item.id, parent!.id, entryIndex - 1)
                  }
                >
                  <ChevronUp />
                </IconButton>
              )}
              {canMoveDown && (
                <IconButton
                  size="icon-xs"
                  label={`下移${item.title}`}
                  onClick={() =>
                    draftIndex >= 0
                      ? move(item, draftSiblings[draftIndex + 1], "after")
                      : reorderEntry(item.id, parent!.id, entryIndex + 1)
                  }
                >
                  <ChevronDown />
                </IconButton>
              )}
            </span>
          )}
          {item.order && <small data-suo-slot="tree-order">{item.order}</small>}
        </div>
        {item.children && (
          <div className="bt-outline-children">
            {item.children.map((child) => row(child, depth + 1))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="bt-outline" role="region" aria-label="列表大纲">
      {row(root, 0)}
    </div>
  );
}
