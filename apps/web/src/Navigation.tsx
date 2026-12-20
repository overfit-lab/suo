import { defaultProjectId } from "../../../packages/contracts/project";
import { useState } from "react";
import {
  Archive,
  Ellipsis,
  FolderOpen,
  GitBranch,
  Layers,
  MessageCircle,
  MessagesSquare,
  PanelLeftClose,
  Pencil,
  Pin,
  Search,
  SquarePen,
  Trash2,
  Settings2,
  X,
  ArrowUpRight,
} from "lucide-react";
import { destinations } from "./destinations";
import {
  RadioMenu,
  Dropdown,
  IconButton,
  type MenuItem,
} from "./components/Actions";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ended, api, refresh, type Item } from "./api";
import { askValue, confirmChoice } from "./components/Decision";
import type { Workspace } from "./main";

export function navigation(work: Workspace, toggle: () => void) {
  const { data, chat, show, go, edit, create } = work;
  const pageMenu = destinations
    .filter((page) => page.group !== "internal")
    .map(({ title, icon: Icon, group }) => ({
      group,
      label: title,
      icon: <Icon />,
      onClick: () => show(title),
    }));
  function menu(row: Item) {
    const items: MenuItem[] = [
      {
        label: "重命名",
        icon: <Pencil />,
        onClick: async () => {
          const title = await askValue("聊天名称", row.title, {
            accept: "保存",
          });
          if (title?.trim()) void edit({ title }, row);
        },
      },
    ];
    if (!row.parentId && !row.archived)
      items.push({
        label: "新建子聊天",
        icon: <MessagesSquare />,
        onClick: () => void create({ relation: "sub", parentId: row.id }),
      });
    if (row.lastSeq)
      items.push({
        label: "创建分支",
        icon: <GitBranch />,
        onClick: () =>
          void create({
            mode: "fork",
            sourceConversationId: row.id,
            throughSeq: row.lastSeq,
          }),
      });
    if (row.lastSeq && !row.parentId && !row.archived)
      items.push({
        label: "创建子分支",
        icon: <GitBranch />,
        onClick: () =>
          void create({
            mode: "fork",
            relation: "sub",
            parentId: row.id,
            sourceConversationId: row.id,
            throughSeq: row.lastSeq,
          }),
      });
    if (row.id !== "main")
      items.push({
        label: row.pinned ? "取消置顶" : "置顶",
        icon: <Pin />,
        onClick: () => void edit({ pinned: !row.pinned }, row),
      });
    if (row.id !== "main")
      items.push(
        {
          label: row.archived ? "恢复聊天" : "归档",
          icon: <Archive />,
          onClick: () => void edit({ archived: !row.archived }, row),
        },
        {
          label: "删除聊天",
          icon: <Trash2 />,
          danger: true,
          onClick: async () => {
            if (
              !(await confirmChoice(
                `将永久删除「${row.title}」的聊天记录和附件。此操作无法撤销。`,
                { title: "删除聊天", accept: "永久删除", destructive: true },
              ))
            )
              return;
            await api(
              "conversations/" + row.id,
              { confirmed: true, expectedRevision: row.revision },
              "DELETE",
            );
            localStorage.removeItem("draft:" + row.id);
            if (chat?.id === row.id) go("main");
            refresh();
          },
        },
      );
    return items;
  }

  const sidebar = <WorkspaceNav {...{ work, toggle, menu }} />;
  return { sidebar, pageMenu, menu };
}

const railLinks = destinations.filter(
  ({ group }) => group === "main" || group === "work" || group === "assistant",
);
function WorkspaceNav({
  work,
  toggle,
  menu,
}: {
  work: Workspace;
  toggle: () => void;
  menu: (row: Item) => MenuItem[];
}) {
  const { data, chat, go, panel, show, create } = work;
  const [term, setTerm] = useState("");
  const query = term.trim().toLocaleLowerCase();
  const counts: Record<string, number> = {
    收件箱: data.inbox.unread + data.approvals.length,
    任务: data.tasks.filter((task) => !ended(task)).length,
  };
  const [projectId, filterProject] = useState("");
  const projects = new Map(data.projects.map((p) => [p.id, p.title]));
  const visible = data.chats.filter(
    (row) => !row.archived && (!projectId || row.projectId === projectId),
  );
  const parents = new Set(visible.map((row) => row.id));
  const children = new Map<string, Item[]>();
  const roots = visible.filter((row) => {
    if (query) return row.title.toLocaleLowerCase().includes(query);
    if (!parents.has(row.parentId)) return true;
    const branch = children.get(row.parentId) ?? [];
    branch.push(row);
    children.set(row.parentId, branch);
    return false;
  });
  function openChat(id: string) {
    setTerm("");
    go(id);
  }
  function entry(row: Item, sub = false) {
    return (
      <div key={row.id}>
        <div className={sub ? "navrow sub" : "navrow"}>
          <Button
            variant="plain"
            size="plain"
            aria-current={row.id === chat.id ? "page" : undefined}
            onClick={() => openChat(row.id)}
          >
            {row.pinned ? (
              <Pin />
            ) : row.projectId !== defaultProjectId ? (
              <FolderOpen />
            ) : row.mode === "fork" ? (
              <GitBranch />
            ) : sub ? (
              <Layers />
            ) : (
              <MessageCircle />
            )}
            <span className="truncate">
              {row.title}
              {row.projectId !== defaultProjectId && (
                <small className="nav-project">
                  {projects.get(row.projectId)}
                </small>
              )}
            </span>
            {row.lastSeq > (row.read || 0) && <i />}
          </Button>
          <Dropdown items={menu(row)}>
            <Button size="icon" variant="ghost" aria-label={row.title + "菜单"}>
              <Ellipsis />
            </Button>
          </Dropdown>
        </div>
        {!sub && children.get(row.id)?.map((child) => entry(child, true))}
      </div>
    );
  }
  return (
    <div className="workspace-nav">
      <nav className="rail" aria-label="工作区">
        <Button
          variant="plain"
          size="plain"
          className="home-link"
          aria-label="前往主对话"
          onClick={() => openChat("main")}
        >
          <img src="/mark.svg" alt="" width="32" />
        </Button>
        <div className="rail-links">
          <Button
            variant="plain"
            size="plain"
            className="rail-link"
            aria-label="打开聊天"
            aria-current={!panel ? "page" : undefined}
            onClick={() => (panel ? show("") : toggle())}
          >
            <MessagesSquare />
            聊天
          </Button>
          {railLinks.map(({ title, icon: Icon, group }, index) => (
            <Button
              key={title}
              className="rail-link"
              variant="plain"
              size="plain"
              data-separate={
                (index > 0 && railLinks[index - 1].group !== group) || undefined
              }
              aria-label={"打开" + title}
              aria-current={panel === title ? "page" : undefined}
              title={title === "搜索" ? "搜索 (Ctrl K)" : title}
              onClick={() => show(title)}
            >
              <Icon />
              {title}
              {!!counts[title] && (
                <span className="rail-count">
                  {counts[title] > 99 ? "99+" : counts[title]}
                </span>
              )}
            </Button>
          ))}
        </div>
        <Button
          variant="plain"
          size="plain"
          className="rail-link preferences"
          aria-label="打开设置"
          aria-current={panel === "设置" ? "page" : undefined}
          onClick={() => show("设置")}
        >
          <Settings2 />
          设置
        </Button>
      </nav>
      <aside className="sidebar" aria-label="聊天列表">
        <header className="brand">
          <strong>
            梭 <span>Suo</span>
          </strong>
          <IconButton label="收起侧栏" onClick={toggle}>
            <PanelLeftClose />
          </IconButton>
        </header>
        <Button
          className="new-chat"
          aria-label="另开聊天"
          onClick={() => create()}
        >
          <SquarePen />
          新建聊天
        </Button>
        <div className="chat-filter">
          <Search />
          <Input
            aria-label="筛选聊天"
            placeholder="筛选聊天"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && term) {
                event.stopPropagation();
                setTerm("");
              }
              if (event.key === "Enter" && roots.length) openChat(roots[0].id);
            }}
          />
          {term && (
            <IconButton label="清空筛选" onClick={() => setTerm("")}>
              <X />
            </IconButton>
          )}
        </div>
        <div className="chatlist">
          <div className="chat-caption">
            <span>{query ? `匹配的聊天 (${roots.length})` : "最近聊天"}</span>
            <RadioMenu
              label="按项目筛选"
              value={projectId || "all"}
              align="end"
              change={(v) => filterProject(v === "all" ? "" : v)}
              options={[
                { value: "all", label: "全部项目" },
                ...data.projects.map((p) => ({ value: p.id, label: p.title })),
              ]}
            >
              <Button variant="ghost" size="sm" aria-label="按项目筛选">
                <FolderOpen />
                <span className="truncate">
                  {projects.get(projectId) ?? "全部项目"}
                </span>
              </Button>
            </RadioMenu>
          </div>
          {roots.map((row) => entry(row))}
          {query && (
            <Button
              className="search-history"
              variant="ghost"
              size="sm"
              onClick={() => {
                setTerm("");
                work.searchHistory(term.trim());
              }}
            >
              <Search />
              搜索历史消息
              <ArrowUpRight />
            </Button>
          )}
        </div>
        <Button
          className="archive-link"
          variant="ghost"
          onClick={() => show("已归档")}
        >
          <Archive />
          已归档
        </Button>
      </aside>
    </div>
  );
}
