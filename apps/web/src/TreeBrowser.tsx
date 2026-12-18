import { useState } from "react";
import { GitFork, List, Search, ChevronRight } from "lucide-react";
import type { Tree } from "../../../packages/behavior/index.ts";
import { branchNames } from "../../../packages/contracts/behavior";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { DeleteRule } from "./DeleteRule";
import { ruleScope, type Snapshot, type Item } from "./api";
import { triggerTitle, type Draft } from "./treeDraft";

export type Branch = ReturnType<Tree["root"]>["children"][number];
export type TreeProps = {
  chat: Item;
  data: Snapshot;
  open: (draft: Draft, path?: number[]) => void;
};
export function filterBranches(branches: Branch[], search: string): Branch[] {
  const query = search.trim().toLocaleLowerCase();
  if (!query) return branches;
  const matches = (title: string, rule?: Item) =>
    [title, rule?.spec.on, rule && triggerTitle(rule.spec)].some((text) =>
      text?.toLocaleLowerCase().includes(query),
    );
  const result: Branch[] = [];
  for (const branch of branches) {
    if (branch.kind === "custom") {
      if (matches(branch.title, branch.rule)) result.push(branch);
    } else if (matches(branch.title)) result.push(branch);
    else {
      const children = branch.children.filter((entry) =>
        matches(entry.title, entry.rule),
      );
      if (children.length) result.push({ ...branch, children });
    }
  }
  return result;
}
export function useTreeBrowser() {
  const [list, setList] = useState(false);
  const [search, query] = useState("");
  const [selected, select] = useState("dispatch");
  const [expanded, expand] = useState<Record<string, boolean>>({});
  const [collapsed, collapse] = useState<boolean>();
  const [camera, move] = useState<import("./treeLayout").Camera>();
  const [matches, reveal] = useState<Record<string, boolean>>({});
  function setSearch(value: string) {
    query(value);
    move(undefined);
    reveal({});
  }
  function visible(id: string, compact = false) {
    return search.trim()
      ? (matches[id] ?? true)
      : (expanded[id] ?? !(collapsed ?? compact));
  }
  function toggle(id: string, compact = false) {
    const update = search.trim() ? reveal : expand;
    const next = !visible(id, compact);
    update((old) => ({ ...(compact && next ? {} : old), [id]: next }));
  }
  function showNew(parent: string) {
    setSearch("");
    if (parent !== "root") expand((old) => ({ ...old, [parent]: true }));
  }
  function foldAll(value: boolean) {
    expand({});
    reveal({});
    collapse(value);
    move(undefined);
  }
  return {
    list,
    setList,
    search,
    setSearch,
    visible,
    toggle,
    showNew,
    selected,
    select,
    camera,
    move,
    foldAll,
  };
}
export type TreeView = ReturnType<typeof useTreeBrowser>;
export function TreeBrowser({ list, setList, search, setSearch }: TreeView) {
  return (
    <div className="tree-browser">
      <div role="group" aria-label="行为树视图">
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={!list}
          onClick={() => setList(false)}
        >
          <GitFork />
          树形
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={list}
          onClick={() => setList(true)}
        >
          <List />
          规则列表
        </Button>
      </div>
      <label className="tree-search">
        <Search size={16} />
        <Input
          type="search"
          aria-label="搜索分支和规则"
          placeholder="搜索分支、规则或触发时机"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
    </div>
  );
}
export function RuleRow({
  rule,
  enabled,
  data,
  chat,
  open,
  list = false,
}: TreeProps & {
  rule: Item;
  enabled: boolean;
  list?: boolean;
}) {
  const draft = rule as unknown as Draft;
  return (
    <div className="tree-leaf tree-rule" role="group" aria-label={rule.title}>
      <Button
        variant="plain"
        size="plain"
        className="rule-open"
        onClick={() => open(draft)}
      >
        <span>
          <b>{rule.title}</b>
          <small>
            {enabled ? "已启用" : rule.enabled ? "学习已关闭" : "已暂停"} ·{" "}
            {triggerTitle(draft.spec)}
          </small>
          <small>
            {list && `${branchNames[draft.spec.parent]} · `}范围 ·{" "}
            {ruleScope(data, rule)}
          </small>
        </span>
        <ChevronRight size={15} />
      </Button>
      <DeleteRule chat={chat} data={data} rule={rule} compact={!list} />
    </div>
  );
}
export function RuleList({
  branches,
  ...props
}: TreeProps & { branches: Branch[] }) {
  const rules = branches.flatMap((branch) =>
    branch.kind === "custom"
      ? [branch]
      : branch.children.filter((entry) => entry.rule),
  );
  return (
    <div className="tree-limb branch-list">
      {rules.length ? (
        rules.map(({ rule, enabled }) => (
          <RuleRow
            key={rule!.id}
            rule={rule!}
            enabled={enabled}
            {...props}
            list
          />
        ))
      ) : (
        <p>暂无符合条件的自定义规则。</p>
      )}
    </div>
  );
}
