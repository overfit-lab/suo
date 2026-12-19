import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  GitFork,
  List,
  Plus,
  Search,
  X,
  History,
  Play,
  Share2,
  Import,
} from "lucide-react";
import type { Workspace } from "./main";
import { api } from "./api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { IconButton } from "./components/Actions";
import { useTreeEditor } from "./useTreeEditor";
import { BehaviorCanvas } from "./BehaviorCanvas";
import { TreeInspector } from "./TreeInspector";
import { TreeOutline } from "./TreeOutline";
import { TreeHistory } from "./TreeHistory";
import { TreeImport, TreeShare } from "./TreeTransfer";
import { TreeSimulation, type Step } from "./TreeSimulation";
import {
  ancestors,
  projectTree,
  type Definition,
  type TreeItem,
} from "./treeModel";
import { layouts, type Direction } from "./treeLayout";
import { exportTree } from "./treeExport";
import "./tree.css";
import "./canvas.css";

export function BehaviorTree(work: Workspace) {
  const { data, error, refetch } = useQuery({
    queryKey: ["bot-tree", work.data.cursor],
    queryFn: () => api<Definition>("tree"),
    placeholderData: keepPreviousData,
  });
  if (error) return <Button onClick={() => refetch()}>重新加载</Button>;
  if (!data) return <p role="status">正在读取行为树…</p>;
  return <Editor work={work} definition={data} reload={refetch} />;
}

function Editor({
  work,
  definition,
  reload,
}: {
  work: Workspace;
  definition: Definition;
  reload: () => Promise<unknown>;
}) {
  const editor = useTreeEditor(work, definition, reload);
  const { model, active, item, open, edit } = editor;
  const svg = useRef<SVGSVGElement>(null);
  const [search, query] = useState("");
  const [list, setList] = useState(
    () => localStorage.getItem("tree.view") === "list",
  );
  const [direction, orient] = useState<Direction>(() => {
    const value = localStorage.getItem("tree.layout");
    return value && Object.hasOwn(layouts, value)
      ? (value as Direction)
      : "radial";
  });
  const [focus, filter] = useState(
    () =>
      localStorage.getItem("tree.focus") ??
      (model.total > 24 ? "custom" : "all"),
  );
  const custom = focus === "custom" && !!model.customCount;
  const [folds, fold] = useState(
    () =>
      new Set(
        [...model.byId.values()]
          .filter(
            (node) =>
              model.total > 18 &&
              node.children?.length &&
              node.parent &&
              node.parent !== "root",
          )
          .map((node) => node.id),
      ),
  );
  const [history, showHistory] = useState(false);
  const [panel, setPanel] = useState<"分享" | "导入" | "仿真">();
  const [steps, result] = useState<Step[]>();
  useEffect(() => {
    if (edit) result(undefined);
    if (!open || !active) return;
    const trail = ancestors(model, item?.parent);
    fold((current) => {
      if (![...current].some((id) => trail.has(id))) return current;
      return new Set([...current].filter((id) => !trail.has(id)));
    });
  }, [active, item?.parent, open, !!edit]);
  const signal = useMemo(
    () =>
      steps
        ? new Map(steps.map((step) => [step.path, step.status]))
        : new Map(definition.lit.map((id) => [id, "lit"])),
    [steps, definition],
  );
  const root = useMemo(() => {
    const reveal = edit ? ancestors(model, active) : new Set<string>();
    if (steps)
      for (const step of steps)
        for (const id of ancestors(model, step.path)) reveal.add(id);
    return projectTree(model, search, custom, folds, reveal);
  }, [model, edit, active, steps, search, custom, folds]);
  const drawer = panel || (open && !!item);
  function tool(next?: typeof panel) {
    result(undefined);
    setPanel(panel === next ? undefined : next);
  }
  async function close() {
    if (edit && !(await editor.leave())) return;
    if (edit) editor.cancel();
    tool();
    editor.show(false);
  }
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        (drawer || history) &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      ) {
        event.preventDefault();
        if (drawer) close();
        else showHistory(false);
      }
    }
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  });
  function toggle(id: string) {
    const next = new Set(folds);
    if (!next.delete(id)) next.add(id);
    fold(next);
  }
  const select = (node: TreeItem) => {
    setPanel(undefined);
    editor.select(node);
  };
  function view(list: boolean) {
    setList(list);
    localStorage.setItem("tree.view", list ? "list" : "canvas");
  }
  function changeFocus(next: string) {
    localStorage.setItem("tree.focus", next);
    filter(next);
    fold(new Set());
  }
  function add(node?: TreeItem) {
    query("");
    tool();
    editor.add(node);
  }
  const display = { model, active, select, signal, toggle };
  const layout = list ? "right" : direction;
  return (
    <div className="bt-shell" role="region" aria-label="行为树">
      <h1 className="sr-only">行为树</h1>
      <div className="bt-toolbar">
        <div className="bt-switch" role="group" aria-label="视图模式">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={!list}
            onClick={() => view(false)}
          >
            <GitFork />
            行为树
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={list}
            onClick={() => view(true)}
          >
            <List />
            列表
          </Button>
        </div>
        {!!model.customCount && (
          <div className="bt-switch" role="group" aria-label="聚焦范围">
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={custom}
              onClick={() => changeFocus("custom")}
            >
              自定义 {model.customCount}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={!custom}
              onClick={() => changeFocus("all")}
            >
              全部 {model.total}
            </Button>
          </div>
        )}
        <label className="bt-search">
          <Search size={15} />
          <Input
            type="search"
            aria-label="搜索行为树节点"
            placeholder="搜索行为树节点…"
            value={search}
            onChange={(event) => {
              query(event.target.value);
              fold(new Set());
              result(undefined);
            }}
          />
        </label>
        <div className="bt-actions">
          {!list && (
            <>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={history}
                onClick={() => showHistory(!history)}
              >
                <History />
                历史
              </Button>
              {(["svg", "png"] as const).map((format) => (
                <Button
                  key={format}
                  size="xs"
                  variant="ghost"
                  aria-label={`导出 ${format.toUpperCase()}`}
                  disabled={!root}
                  onClick={() => exportTree(svg.current!, format)}
                >
                  {format.toUpperCase()}
                </Button>
              ))}
              <Button
                variant="ghost"
                size="xs"
                disabled={!!edit}
                aria-pressed={panel === "分享"}
                onClick={() => tool("分享")}
              >
                <Share2 />
                分享
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={!!edit}
                aria-pressed={panel === "导入"}
                onClick={() => tool("导入")}
              >
                <Import />
                导入
              </Button>
            </>
          )}
          <Button
            size="sm"
            disabled={!!edit || editor.busy}
            onClick={() => add()}
          >
            <Plus />
            新建
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-pressed={panel === "仿真"}
            disabled={!!edit}
            onClick={() => tool("仿真")}
          >
            <Play />
            仿真
          </Button>
        </div>
      </div>
      {!list && history && (
        <TreeHistory model={editor.original} cursor={work.data.cursor} />
      )}
      <div className="bt-split" data-list={list}>
        {root ? (
          <>
            {list && (
              <TreeOutline
                {...display}
                root={root}
                move={editor.move}
                disabled={!!edit || editor.busy}
              />
            )}
            <BehaviorCanvas
              {...display}
              root={root}
              svg={svg}
              list={list}
              direction={layout}
              resetKey={`${layout}:${search}:${custom}`}
              orient={(next) => {
                if (next === "list") return view(true);
                localStorage.setItem("tree.layout", next);
                orient(next);
              }}
              collapsed={!!folds.size}
              foldAll={() =>
                fold(
                  folds.size
                    ? new Set()
                    : new Set(
                        [...model.byId.values()]
                          .filter(
                            (node) => node.parent && node.children?.length,
                          )
                          .map((node) => node.id),
                      ),
                )
              }
              background={() => {
                if (!panel && !edit) close();
              }}
            />
          </>
        ) : (
          <p className="bt-empty" role="status">
            没有匹配的节点
          </p>
        )}
        {drawer && (
          <aside
            className="bt-detail"
            key={panel ?? active}
            aria-label={panel ?? "节点详情"}
          >
            <div className="bt-heading">
              <strong>{panel ?? "节点详情"}</strong>
              <IconButton label="收起" onClick={close}>
                <X />
              </IconButton>
            </div>
            {panel === "分享" && <TreeShare editor={editor} />}
            {panel === "导入" && (
              <TreeImport
                editor={editor}
                stage={(draft) => {
                  query("");
                  tool();
                  editor.stage(draft);
                }}
              />
            )}
            {panel === "仿真" && (
              <TreeSimulation
                currentChat={work.chat.id}
                chats={work.data.chats}
                item={item}
                model={model}
                steps={steps}
                result={result}
                select={select}
              />
            )}
            {!panel && item && (
              <TreeInspector editor={editor} item={item} add={add} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
