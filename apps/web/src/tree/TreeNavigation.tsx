import type { RefObject } from "react";
import { ChevronDown, ChevronUp, ChevronRight, Search } from "lucide-react";
import { IconButton } from "../components/Actions";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { ancestors, type Model, type TreeItem } from "./treeModel";

export function TreeSearch({
  term,
  change,
  root,
  active,
  select,
  inputRef,
}: {
  term: string;
  change: (term: string) => void;
  root?: TreeItem;
  active: string;
  select: (item: TreeItem) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const matches: TreeItem[] = [];
  function visit(item: TreeItem) {
    if (item.match) matches.push(item);
    item.children?.forEach(visit);
  }
  if (root && term.trim()) visit(root);
  const index = matches.findIndex((match) => match.id === active);
  function move(step: number) {
    if (!matches.length) return;
    const start = index < 0 && step < 0 ? 0 : index;
    select(matches[(start + matches.length + step) % matches.length]);
  }
  return (
    <div className="bt-search">
      <Search size={14} aria-hidden="true" />
      <Input
        ref={inputRef}
        type="search"
        aria-label="搜索行为树节点"
        placeholder="搜索节点、条件或动作…"
        value={term}
        onValueChange={change}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && term) {
            event.preventDefault();
            event.stopPropagation();
            change("");
          } else if (event.key === "Enter") {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          }
        }}
      />
      {!term.trim() && (
        <kbd className="bt-search-kbd" aria-hidden="true">
          /
        </kbd>
      )}
      {!!term.trim() && (
        <div className="bt-matches">
          <small role="status">
            {index < 0
              ? `${matches.length} 项`
              : `${index + 1} / ${matches.length}`}
          </small>
          <IconButton
            size="icon-xs"
            label="上一个匹配节点"
            disabled={!matches.length}
            onClick={() => move(-1)}
          >
            <ChevronUp />
          </IconButton>
          <IconButton
            size="icon-xs"
            label="下一个匹配节点"
            disabled={!matches.length}
            onClick={() => move(1)}
          >
            <ChevronDown />
          </IconButton>
        </div>
      )}
    </div>
  );
}

export function TreePath({
  model,
  item,
  select,
}: {
  model: Model;
  item: TreeItem;
  select: (node: TreeItem) => void;
}) {
  const path = [...ancestors(model, item.parent)].reverse();
  if (!path.length) return null;
  return (
    <nav className="bt-path" aria-label="节点路径">
      {path.map((id) => {
        const parent = model.byId.get(id)!;
        return (
          <span key={id}>
            <Button
              variant="ghost"
              size="xs"
              aria-label={`前往${parent.title}`}
              onClick={() => select(parent)}
            >
              {parent.title}
            </Button>
            {id !== item.parent && <ChevronRight aria-hidden="true" />}
          </span>
        );
      })}
    </nav>
  );
}
