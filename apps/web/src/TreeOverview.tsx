import { useState } from "react";
import { ScrollArea } from "./components/ui/scroll-area";
import { Switch } from "./components/ui/switch";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { LockKeyhole, Plus, Pencil } from "lucide-react";
import { RadialTree, groups } from "./RadialTree";
import type { Tree } from "../../../packages/behavior/index.ts";
import type { Parent } from "../../../packages/contracts/behavior";
import { action, api, ruleScope } from "./api";
import { Button } from "./components/ui/button";
import { DeleteRule } from "./DeleteRule";
import {
  TreeBrowser,
  RuleList,
  RuleRow,
  filterBranches,
  type Branch,
  type TreeProps,
  type TreeView,
} from "./TreeBrowser";
import { CreateBranch } from "./CreateBranch";
import { kinds, summary } from "./TreeNodes";
import { triggerTitle, type Draft } from "./treeDraft";

function CustomBranch({
  branch,
  data,
  chat,
  open,
}: { branch: Extract<Branch, { kind: "custom" }> } & TreeProps) {
  const { rule } = branch;
  const draft = rule as unknown as Draft;
  const { root } = draft.spec;
  const children = root.children;
  const nodes = children ?? [root];
  return (
    <aside
      role="region"
      className="map-panel custom-branch"
      aria-label={rule.title}
    >
      <header>
        <Button
          variant="plain"
          size="plain"
          className="branch-label"
          onClick={() => open(draft)}
        >
          <span>
            <b>{rule.title}</b>
            <small>
              {triggerTitle(draft.spec)} · 范围 · {ruleScope(data, rule)}
              {!branch.enabled &&
                (rule.enabled ? " · 学习已关闭" : " · 已暂停")}
            </small>
          </span>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => open(draft)}>
          <Pencil />
          编辑分支
        </Button>
        <Switch
          aria-label={rule.title}
          checked={rule.enabled}
          onCheckedChange={(enabled) =>
            action(chat.id, enabled ? "rule.enable" : "rule.disable", {
              id: rule.id,
              expectedRevision: rule.revision,
            })
          }
        />
        <DeleteRule chat={chat} data={data} rule={rule} compact />
      </header>
      <div className="branch-summary">
        {children && (
          <Button size="sm" variant="ghost" onClick={() => open(draft, [])}>
            {kinds[root.type][0]}
          </Button>
        )}
        {nodes.map((node, index) => {
          const [name, Icon] = kinds[node.type];
          return (
            <Button
              size="sm"
              variant="outline"
              key={index}
              onClick={() => open(draft, children ? [index] : [])}
            >
              <Icon />
              <span className="truncate">
                {name} · {summary(node, data.skills)}
              </span>
            </Button>
          );
        })}
      </div>
    </aside>
  );
}

export function TreeOverview({
  view,
  ...props
}: TreeProps & { view: TreeView }) {
  const { chat, data, open } = props;
  const [creating, create] = useState<Parent>();
  const {
    data: root,
    error,
    refetch,
  } = useQuery({
    queryKey: ["bot-tree", data.cursor],
    queryFn: () => api<ReturnType<Tree["root"]>>("tree"),
    placeholderData: keepPreviousData,
  });
  const branches = filterBranches(root?.children || [], view.search);
  const selected = branches.find(
    (b) =>
      b.id === view.selected ||
      (b.kind === "builtin" &&
        b.children.some((child) => child.id === view.selected)),
  );
  const branch =
    view.selected === "root" && !view.search
      ? undefined
      : (selected ?? branches.find((b) => b.id === "dispatch") ?? branches[0]);
  const active = selected ? view.selected : (branch?.id ?? "root");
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
      <div className="page-content tree-page tree-overview" data-page="行为树">
        <div className="row tree-heading">
          <h1>行为树</h1>
          <small>所有聊天共享</small>
          <Button onClick={() => create("root")}>
            <Plus />
            新建分支
          </Button>
        </div>
        <TreeBrowser {...view} />
        {error ? (
          <Button onClick={() => refetch()}>重新加载</Button>
        ) : !root ? (
          <p role="status">正在读取行为树…</p>
        ) : view.list ? (
          <RuleList branches={branches} {...props} />
        ) : !branches.length ? (
          <p role="status">没有匹配的分支或规则。</p>
        ) : (
          <div className="tree-shell tree-map">
            <RadialTree
              branches={branches}
              view={view}
              active={active}
              open={open}
            />
            {!branch ? (
              <aside className="map-panel">
                <h2>{root.title} · 根节点</h2>
                <p>各分支独立判断，匹配的根分支优先处理事件。</p>
                {branches.map((b) => (
                  <Button
                    variant="ghost"
                    key={b.id}
                    onClick={() => view.select(b.id)}
                  >
                    {b.title}
                  </Button>
                ))}
              </aside>
            ) : branch.kind === "custom" ? (
              <CustomBranch branch={branch} {...props} />
            ) : (
              <aside
                className="map-panel"
                role="region"
                aria-label={branch.title}
                key={branch.id}
              >
                <header>
                  <h2>{branch.title}</h2>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`在${branch.title}添加规则`}
                    onClick={() => create(branch.id)}
                  >
                    <Plus />
                    添加规则
                  </Button>
                </header>
                <p>{groups[branch.id][1]}</p>
                {branch.children.map(
                  ({ id, rule, title, description, enabled, locked }) => (
                    <div
                      key={id}
                      className="node-detail"
                      data-selected={active === id}
                      ref={(el) => {
                        if (el && active === id) {
                          const wrap = el.parentElement!;
                          if (wrap.scrollHeight > wrap.clientHeight)
                            wrap.scrollTop =
                              el.offsetTop -
                              wrap.clientHeight / 2 +
                              el.clientHeight / 2;
                        }
                      }}
                    >
                      {rule ? (
                        <RuleRow rule={rule} enabled={enabled} {...props} />
                      ) : (
                        <div className="tree-leaf">
                          <button onClick={() => view.select(id)}>
                            <b>{title}</b>
                            <small>{description}</small>
                          </button>
                          {locked ? (
                            <LockKeyhole aria-label="固定节点" />
                          ) : (
                            <Switch
                              aria-label={title}
                              checked={enabled}
                              onCheckedChange={async (next) => {
                                try {
                                  await action(chat.id, "tree.toggle", {
                                    id,
                                    enabled: next,
                                    expectedRevision: root.revision,
                                  });
                                } finally {
                                  await refetch();
                                }
                              }}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  ),
                )}
              </aside>
            )}
          </div>
        )}
        {creating && (
          <CreateBranch
            parent={creating}
            chat={chat.id}
            data={data}
            close={(saved) => {
              if (saved) {
                view.showNew(creating);
                view.select(saved);
              }
              create(undefined);
            }}
            edit={(draft) => {
              view.showNew(creating);
              open(draft);
            }}
          />
        )}
      </div>
    </ScrollArea>
  );
}
