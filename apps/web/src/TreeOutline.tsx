import { useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  File,
  Folder,
} from "lucide-react";
import { IconButton } from "./components/Actions";
import type { TreeDisplay } from "./BehaviorCanvas";
import { acceptsChildren, type TreeItem } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";

export function TreeOutline({
  root,
  model,
  active,
  select,
  toggle,
  signal,
  move,
  disabled,
}: TreeDisplay & { move: TreeEditor["move"]; disabled: boolean }) {
  const source = useRef<TreeItem>(null);
  const [over, highlight] = useState("");
  function end() {
    source.current = null;
    highlight("");
  }
  function row(item: TreeItem, depth: number): ReactNode {
    const folder = !!(item.children?.length || item.folded);
    const Icon = folder ? Folder : File;
    const Arrow = item.folded ? ChevronRight : ChevronDown;
    const parent = model.byId.get(item.parent ?? "");
    const siblings = parent?.children?.filter((child) => child.draft) ?? [];
    const index = siblings.findIndex((node) => node.id === item.id);
    const reorder = index >= 0 && siblings.length > 1;
    return (
      <div key={item.id}>
        <div
          className="bt-row"
          data-on={active === item.id}
          data-signal={signal.get(item.id)}
          data-over={over === item.id}
          style={{ paddingLeft: 6 + depth * 15 }}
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
          {folder && item.parent ? (
            <IconButton
              size="icon-xs"
              label={`${item.folded ? "展开" : "折叠"}${item.title}`}
              onClick={() => toggle(item.id)}
            >
              <Arrow />
            </IconButton>
          ) : (
            <span className="size-6 shrink-0" />
          )}
          <button
            className="bt-pick"
            aria-pressed={item.id === active}
            title={item.detail}
            onClick={() => select(item)}
          >
            <small>{item.order}</small>
            <Icon size={14} />
            <span className="truncate">{item.title}</span>
            {item.enabled === false && <small>停用</small>}
          </button>
          {!disabled && reorder && (
            <span className="bt-move">
              {index > 0 && (
                <IconButton
                  size="icon-xs"
                  label={`上移${item.title}`}
                  onClick={() => move(item, siblings[index - 1], "before")}
                >
                  <ChevronUp />
                </IconButton>
              )}
              {index < siblings.length - 1 && (
                <IconButton
                  size="icon-xs"
                  label={`下移${item.title}`}
                  onClick={() => move(item, siblings[index + 1], "after")}
                >
                  <ChevronDown />
                </IconButton>
              )}
            </span>
          )}
        </div>
        {item.children?.map((child) => row(child, depth + 1))}
      </div>
    );
  }
  return (
    <div className="bt-outline" role="region" aria-label="列表大纲">
      {row(root, 0)}
    </div>
  );
}
