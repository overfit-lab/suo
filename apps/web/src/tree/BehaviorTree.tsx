import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Play, X } from "lucide-react";
import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import type { Workspace } from "../main";
import { api } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import { TreePath } from "./TreeNavigation";
import { IconButton } from "../components/Actions";
import { useTreeEditor } from "./useTreeEditor";
import { BehaviorCanvas } from "./BehaviorCanvas";
import { TreeInspector } from "./TreeInspector";
import { TreeOutline } from "./TreeOutline";
import { TreeHistory } from "./TreeHistory";
import { TreeImport, TreeShare } from "./TreeTransfer";
import { TreeSimulation, type Step } from "./TreeSimulation";
import { TreeToolbar, type ToolPanel, type ViewMode } from "./TreeToolbar";
import {
  ancestors,
  projectTree,
  type Definition,
  type TreeItem,
} from "./treeModel";
import { defaultLayout, layouts, type Direction } from "./treeLayout";
import { exportTree } from "./treeExport";
import "./tree.css";
import "./treeOutline.css";
import "./treeInspector.css";
import "./treeTools.css";
import "./canvas.css";

export function BehaviorTree(work: Workspace) {
  const { data, error, refetch } = useQuery({
    queryKey: queryKeys.botTree(),
    queryFn: () => api<Definition>("tree"),
    placeholderData: keepPreviousData,
  });
  if (error) return <Button onClick={() => refetch()}>重新加载</Button>;
  if (!data) return <p role="status">正在读取行为树…</p>;
  return <Editor work={work} definition={data} reload={refetch} />;
}

function initialViewMode(): ViewMode {
  const stored = localStorage.getItem("tree.view");
  if (stored === "canvas" || stored === "split" || stored === "list")
    return stored;
  return "split";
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
  const editor = useTreeEditor(
    { data: work.data, unsaved: work.unsaved },
    definition,
    reload,
  );
  const { model, active, item, open, edit } = editor;
  const svg = useRef<SVGSVGElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<{
    zoom: (factor: number) => void;
    reset: () => void;
  }>(null);
  const [search, query] = useState("");
  const [mode, setViewMode] = useState<ViewMode>(initialViewMode);
  const [direction, orient] = useState<Direction>(() => {
    const value = localStorage.getItem("tree.layout");
    return value && Object.hasOwn(layouts, value)
      ? (value as Direction)
      : defaultLayout;
  });
  const [focus, filter] = useState(
    () => localStorage.getItem("tree.focus") ?? "all",
  );
  const custom = focus === "custom" && !!model.customCount;
  const [folds, fold] = useState<Set<string>>(() => new Set());
  const [panel, setPanel] = useState<ToolPanel>();
  const [autoSimulate, setAutoSimulate] = useState(false);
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

  function openTool(next?: ToolPanel) {
    result(undefined);
    setAutoSimulate(false);
    setPanel((prev) => (prev === next ? undefined : next));
  }

  function testItem() {
    result(undefined);
    setAutoSimulate(true);
    setPanel("仿真");
  }

  async function close() {
    if (edit && !(await editor.leave())) return;
    if (edit) editor.cancel();
    openTool();
    editor.show(false);
  }

  useShortcut("mod+k /", () => searchRef.current?.focus(), {
    allowInInput: false,
    description: "搜索行为树节点",
  });
  useShortcut("n", () => add(), {
    allowInInput: false,
    when: () => !edit && !editor.busy,
    description: "新建规则",
  });
  useShortcut("t", () => testItem(), {
    allowInInput: false,
    when: () => !edit && !!item && item.id !== "root",
    description: "测试当前节点",
  });
  useShortcut("0", () => viewportRef.current?.reset(), {
    allowInInput: false,
    when: () => mode !== "list",
    description: "画布适配全树",
  });
  useShortcut("=", () => viewportRef.current?.zoom(1.2), {
    allowInInput: false,
    when: () => mode !== "list",
    description: "放大画布",
  });
  useShortcut("-", () => viewportRef.current?.zoom(0.83), {
    allowInInput: false,
    when: () => mode !== "list",
    description: "缩小画布",
  });

  const closeRef = useRef({ drawer: false, close: () => {} });
  closeRef.current = { drawer: !!drawer, close: () => void close() };
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        closeRef.current.drawer &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      ) {
        event.preventDefault();
        closeRef.current.close();
      }
    }
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, []);

  const toggle = useCallback((id: string) => {
    fold((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const editorSelect = editor.select;
  const select = useCallback(
    (node: TreeItem) => {
      setPanel((prev) => (prev === "仿真" ? prev : undefined));
      void editorSelect(node);
    },
    [editorSelect],
  );

  function setMode(next: ViewMode) {
    setViewMode(next);
    localStorage.setItem("tree.view", next);
  }

  function changeFocus(next: string) {
    localStorage.setItem("tree.focus", next);
    filter(next);
    fold(new Set());
  }

  const editorAdd = editor.add;
  const add = useCallback(
    (node?: TreeItem) => {
      query("");
      result(undefined);
      setAutoSimulate(false);
      setPanel(undefined);
      void editorAdd(node);
    },
    [editorAdd],
  );

  const showOutline = mode === "split" || mode === "list";
  const showCanvas = mode === "canvas" || mode === "split";
  const display = {
    model,
    active,
    select,
    signal,
    toggle,
    simulating: !!steps?.length,
    addChild: !edit && !editor.busy ? add : undefined,
  };

  const drawerNode = drawer ? (
    <aside
      className="bt-detail"
      key={panel ?? active}
      aria-label={panel ?? "节点详情"}
    >
      <div className="bt-heading">
        {!panel && item?.parent && !edit ? (
          <TreePath model={model} item={item} select={select} />
        ) : (
          <strong>{panel ?? "节点详情"}</strong>
        )}
        <div className="bt-heading-actions">
          {!panel && item && item.id !== "root" && !edit && !editor.addingEntry && (
            <Button
              size="xs"
              variant="ghost"
              aria-label={`测试${item.title}`}
              onClick={testItem}
            >
              <Play size={12} aria-hidden="true" />
              测试
            </Button>
          )}
          <IconButton label="收起" onClick={close}>
            <X />
          </IconButton>
        </div>
      </div>
      {panel === "历史" && (
        <TreeHistory
          model={editor.original}
          revision={definition.revision}
          onRestored={reload}
        />
      )}
      {panel === "分享" && <TreeShare editor={editor} />}
      {panel === "导入" && (
        <TreeImport
          editor={editor}
          stage={(draft) => {
            query("");
            openTool();
            editor.stage(draft);
          }}
        />
      )}
      {panel === "仿真" && (
        <TreeSimulation
          key={`${item?.id ?? "root"}-${autoSimulate}`}
          conversations={work.data.conversations}
          item={item}
          model={model}
          limits={editor.limits}
          autoRun={autoSimulate}
          steps={steps}
          result={result}
          select={select}
        />
      )}
      {!panel && item && <TreeInspector editor={editor} item={item} add={add} />}
    </aside>
  ) : null;

  const canvasNode = root ? (
    <BehaviorCanvas
      {...display}
      root={root}
      svg={svg}
      direction={direction}
      resetKey={`${mode}:${direction}:${search}:${custom}`}
      viewportRef={viewportRef}
      orient={(next) => {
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
                  .filter((node) => node.parent && node.children?.length)
                  .map((node) => node.id),
              ),
        )
      }
      background={() => {
        if (!panel && !edit) void close();
      }}
    />
  ) : (
    <p className="bt-empty" role="status">
      没有匹配的节点
    </p>
  );

  const outlineNode = root ? (
    <TreeOutline
      {...display}
      root={root}
      move={editor.move}
      reorderEntry={editor.reorderEntry}
      disabled={!!edit || editor.busy}
    />
  ) : (
    <p className="bt-empty" role="status">
      没有匹配的节点
    </p>
  );

  return (
    <div className="bt-shell" role="region" aria-label="行为树">
      <h1 className="sr-only">行为树</h1>
      <TreeToolbar
        mode={mode}
        setMode={setMode}
        custom={custom}
        model={model}
        changeFocus={changeFocus}
        search={search}
        onSearch={(term) => {
          query(term);
          fold(new Set());
          result(undefined);
        }}
        active={active}
        root={root}
        select={select}
        panel={panel}
        openTool={openTool}
        editing={!!edit}
        busy={editor.busy}
        onAdd={() => add()}
        onExport={(format) => {
          if (svg.current) exportTree(svg.current, format);
        }}
        searchRef={searchRef}
      />

      <Resizable
        key={mode}
        className="bt-workbench"
        data-mode={mode}
        aria-label="行为树工作区"
      >
        {showOutline && (
          <ResizablePanel
            className="bt-pane bt-pane-outline"
            defaultSize={mode === "list" ? undefined : "248px"}
            minSize={mode === "list" ? 30 : "200px"}
            maxSize={mode === "list" ? 80 : "380px"}
          >
            {outlineNode}
          </ResizablePanel>
        )}
        {showOutline && showCanvas && (
          <ResizableHandle className="bt-resize-handle" aria-label="调整大纲宽度" />
        )}
        {showCanvas && (
          <ResizablePanel className="bt-pane bt-pane-stage" minSize={30}>
            {canvasNode}
          </ResizablePanel>
        )}
        {drawer && (
          <>
            <ResizableHandle
              className="bt-resize-handle"
              aria-label="调整详情面板宽度"
            />
            <ResizablePanel
              className="bt-pane bt-pane-detail"
              defaultSize="384px"
              minSize="320px"
              maxSize="520px"
            >
              {drawerNode}
            </ResizablePanel>
          </>
        )}
      </Resizable>
    </div>
  );
}
