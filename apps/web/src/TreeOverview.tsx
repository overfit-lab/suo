import { useState } from "react";
import { ScrollArea } from "./components/ui/scroll-area";
import { Switch } from "./components/ui/switch";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import {
  ShieldCheck,
  Layers,
  GitFork,
  Clock3,
  LockKeyhole,
  ChevronRight,
  Plus,
  Pencil,
  Workflow,
} from "lucide-react";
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

const builtin = {
  safety: [ShieldCheck, "决定哪些操作需要你的批准"],
  context_assembly: [Layers, "选择交给助手的资料"],
  dispatch: [GitFork, "按顺序处理剩余事件，首个匹配的规则生效"],
  self_maintenance: [Clock3, "处理到期事项和操作结果"],
} as const;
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
    <section className="tree-limb custom-branch" aria-label={rule.title}>
      <header>
        <Button
          variant="plain"
          size="plain"
          className="branch-label"
          onClick={() => open(draft)}
        >
          <span className="branch-icon">
            <Workflow />
          </span>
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
    </section>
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
        </div>
        <TreeBrowser {...view} />
        {error ? (
          <Button onClick={() => refetch()}>重新加载</Button>
        ) : (
          root && (
            <div className="tree-shell tree-map">
              <div className="tree-origin">
                <span className="branch-label">
                  <img width="32" alt="" src="/mark.svg" />
                  <span>
                    <b>{root.title} · 根节点</b>
                    <small>各分支独立判断，匹配的根分支优先处理事件。</small>
                  </span>
                </span>
                <Button onClick={() => create("root")}>
                  <Plus />
                  新建分支
                </Button>
              </div>
              {view.list ? (
                <RuleList branches={branches} {...props} />
              ) : (
                <div className="tree-limbs">
                  {!branches.length && (
                    <p className="tree-limb p-4">没有匹配的分支或规则。</p>
                  )}
                  {branches.map((branch) => {
                    if (branch.kind === "custom")
                      return (
                        <CustomBranch
                          key={branch.id}
                          branch={branch}
                          data={data}
                          chat={chat}
                          open={open}
                        />
                      );
                    const { id, title, children } = branch;
                    const [Icon, description] = builtin[id];
                    const visible = view.visible(id);
                    return (
                      <section
                        className="tree-limb"
                        key={id}
                        aria-label={title}
                        data-branch={id}
                      >
                        <header>
                          <Button
                            variant="plain"
                            size="plain"
                            className="branch-label"
                            aria-expanded={visible}
                            onClick={() => view.toggle(id)}
                          >
                            <ChevronRight className="branch-chevron" />
                            <span className="branch-icon">
                              <Icon />
                            </span>
                            <span>
                              <b>{title}</b>
                              <small>{description}</small>
                            </span>
                          </Button>
                          <small>{children.length} 个节点</small>
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`在${title}添加规则`}
                            onClick={() => create(id)}
                          >
                            <Plus />
                            添加规则
                          </Button>
                        </header>
                        {visible && (
                          <div className="tree-leaves">
                            {children.map(
                              ({
                                id,
                                rule,
                                title,
                                description,
                                enabled,
                                locked,
                              }) =>
                                rule ? (
                                  <RuleRow
                                    key={id}
                                    rule={rule}
                                    enabled={enabled}
                                    {...props}
                                  />
                                ) : (
                                  <div key={id} className="tree-leaf">
                                    <span>
                                      <b>{title}</b>
                                      <small>{description}</small>
                                    </span>
                                    {locked ? (
                                      <LockKeyhole aria-label="固定节点" />
                                    ) : (
                                      <Switch
                                        aria-label={title}
                                        checked={enabled}
                                        onCheckedChange={async (next) => {
                                          try {
                                            await action(
                                              chat.id,
                                              "tree.toggle",
                                              {
                                                id,
                                                enabled: next,
                                                expectedRevision: root.revision,
                                              },
                                            );
                                          } finally {
                                            await refetch();
                                          }
                                        }}
                                      />
                                    )}
                                  </div>
                                ),
                            )}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          )
        )}
        {creating && (
          <CreateBranch
            parent={creating}
            chat={chat.id}
            data={data}
            close={(saved) => {
              if (saved) view.showNew(creating);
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
