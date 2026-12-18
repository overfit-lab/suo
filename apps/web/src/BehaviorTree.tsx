import { useEffect } from "react";
import { branchNames } from "../../../packages/contracts/behavior";
import { ScrollArea } from "./components/ui/scroll-area";
import {
  ChevronDown,
  GitMerge,
  Minus,
  Play,
  Plus,
  Redo2,
  Undo2,
  Zap,
} from "lucide-react";
import type { Workspace } from "./main";
import { IconButton, Dropdown } from "./components/Actions";
import { Button } from "./components/ui/button";

import { DeleteRule } from "./DeleteRule";
import { useTreeBrowser } from "./TreeBrowser";
import { TreeOverview } from "./TreeOverview";
import type { Draft } from "./treeDraft";
import "./tree.css";
import "./overview.css";
import { TreeInspector } from "./TreeInspector";
import { useTreeEditor } from "./useTreeEditor";
export function BehaviorTree(work: Workspace) {
  const view = useTreeBrowser();
  const { editing } = work;
  if (!editing)
    return (
      <TreeOverview
        view={view}
        chat={work.chat}
        data={work.data}
        open={(draft, path) => work.editTree({ draft, path })}
      />
    );
  return <Editor work={work} {...editing} select={view.select} />;
}
function Editor({
  work,
  draft: initial,
  path: initialPath,
  select,
}: {
  work: Workspace;
  draft: Draft;
  select: (id: string) => void;
  path?: number[];
}) {
  const editor = useTreeEditor(work, initial, initialPath);
  const {
    data,
    types,
    append,
    rules,
    draft,
    path,
    focus,
    testing,
    test,
    zoom,
    scale,
    busy,
    past,
    future,
    dirty,
    canvas,
    latest,
    stale,
    spec,
    root,
    title,
    open,
    history,
    save,
    render,
  } = editor;
  useEffect(() => {
    if (draft.id && !dirty) {
      select(draft.id);
      window.history.replaceState(
        { ...window.history.state, editor: { draft } },
        "",
      );
    }
  }, [draft, dirty]);
  useEffect(() => {
    if (!dirty && draft.id) return;
    work.unsaved.current = true;
    return () => {
      work.unsaved.current = false;
    };
  }, [dirty, draft.id]);
  return (
    <ScrollArea
      className="page-frame"
      viewportProps={{
        className: "page-scroll",
        role: "region",
        tabIndex: 0,
        "aria-label": "行为树",
      }}
    >
      <div className="page-content tree-page tree-editor" data-page="行为树">
        <div className="row tree-heading">
          <small>所在位置 · {branchNames[spec.parent]}</small>
          <div className="row">
            <small className="truncate">
              {spec.scope?.conversationId
                ? data.chats.find(
                    (row) => row.id === spec.scope?.conversationId,
                  )?.title
                : "所有聊天"}
            </small>
            <Dropdown
              items={Object.entries(types).map(([type, label]) => ({
                label,
                onClick: () => append([], type),
              }))}
            >
              <Button variant="outline">
                <Plus />
                添加节点
              </Button>
            </Dropdown>
          </div>
        </div>
        <div className="tree-shell">
          <div className="tree-bar row">
            <div className="row tree-name">
              {rules.length ? (
                <Dropdown
                  align="start"
                  items={rules.map((rule) => ({
                    id: rule.id,
                    label: rule.title + (rule.enabled ? "" : " · 已暂停"),
                    onClick: () => open(rule as unknown as Draft),
                  }))}
                >
                  <Button variant="ghost" aria-label="切换分支">
                    <GitMerge />
                    <span className="truncate">{draft.title || "未命名"}</span>
                    <ChevronDown />
                  </Button>
                </Dropdown>
              ) : (
                <strong>{draft.title}</strong>
              )}
              <small>
                {!draft.id
                  ? "新草稿"
                  : `版本 ${draft.version} · ${draft.enabled ? "已启用" : "已暂停"}`}
                {dirty ? " · 未保存" : ""}
              </small>
            </div>
            <div className="row">
              {latest && (
                <DeleteRule
                  chat={work.chat}
                  data={data}
                  rule={latest}
                  disabled={busy || !!stale}
                  dirty={dirty}
                  deleted={() => {
                    work.unsaved.current = false;
                    work.back();
                  }}
                />
              )}
              <IconButton
                label="撤销"
                disabled={!past.length}
                onClick={() => history(true)}
              >
                <Undo2 />
              </IconButton>
              <IconButton
                label="重做"
                disabled={!future.length}
                onClick={() => history(false)}
              >
                <Redo2 />
              </IconButton>
              <Button variant="outline" onClick={() => test(!testing)}>
                <Play />
                模拟
              </Button>
              <Button
                onClick={save}
                disabled={
                  busy ||
                  !!stale ||
                  !draft.title.trim() ||
                  !spec.on.trim() ||
                  (!dirty && !!draft.id)
                }
              >
                {draft.id ? "保存修改" : "保存并启用"}
              </Button>
            </div>
          </div>
          {dirty && stale && (
            <div className="row px-4">
              此规则已有更新，请重新载入后再编辑。
              <Button
                variant="ghost"
                onClick={() => open(latest as unknown as Draft)}
              >
                重新载入
              </Button>
            </div>
          )}
          <div className="tree-body">
            <div className="tree-stage">
              <ScrollArea
                className="tree-canvas-frame"
                horizontal
                viewportProps={{
                  className: "tree-canvas",
                  ref: canvas,
                  role: "region",
                  tabIndex: 0,
                  "aria-label": "行为树画布",
                }}
              >
                <div className="tree-graph" style={{ zoom: zoom / 100 }}>
                  <Button
                    variant="plain"
                    size="plain"
                    className="tree-node tree-trigger"
                    aria-pressed={!path}
                    onClick={() => {
                      focus(null);
                      test(false);
                    }}
                  >
                    <span className="tree-icon">
                      <Zap />
                    </span>
                    <span>
                      <b>触发时机</b>
                      <small>{title}</small>
                    </span>
                  </Button>
                  <ul>{render(root, [])}</ul>
                </div>
              </ScrollArea>
              <div className="tree-zoom">
                <IconButton
                  label="缩小"
                  disabled={zoom <= 45}
                  onClick={() => scale(zoom - 10)}
                >
                  <Minus />
                </IconButton>
                <Button
                  variant="plain"
                  size="plain"
                  onClick={() => scale(100)}
                  aria-label="重置缩放"
                >
                  {zoom}%
                </Button>
                <IconButton
                  label="放大"
                  disabled={zoom >= 145}
                  onClick={() => scale(zoom + 10)}
                >
                  <Plus />
                </IconButton>
              </div>
            </div>
            <TreeInspector {...editor} />
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
