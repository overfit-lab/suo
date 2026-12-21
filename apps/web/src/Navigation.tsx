import { defaultProjectId } from "../../../packages/contracts/project";
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  ChevronDown,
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
  X,
} from "lucide-react";
import {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem as SdkMenuItem,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import { destinations } from "./destinations";
import { RadioMenu, IconButton, type MenuItem } from "./components/Actions";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { api, refresh, type Item } from "./api";
import { askValue, confirmChoice } from "./components/Decision";
import type { Workspace } from "./main";
import { buildChatTree } from "./chatList";

const collapsedStorageKey = "nav:collapsed";

function loadCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(collapsedStorageKey);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function navigation(work: Workspace, toggle: () => void) {
  const { chat, show, go, edit, create } = work;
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

function ChatTypeIcon({ row, sub }: { row: Item; sub: boolean }) {
  if (row.mode === "fork") return <GitBranch aria-hidden="true" />;
  if (sub) return <Layers aria-hidden="true" />;
  return <MessageCircle aria-hidden="true" />;
}

function NavRow({
  row,
  sub,
  active,
  highlighted,
  projectTitle,
  items,
  childCount,
  collapsed,
  hiddenUnread,
  onToggleChildren,
  onOpen,
}: {
  row: Item;
  sub: boolean;
  active: boolean;
  highlighted: boolean;
  projectTitle?: string;
  items: MenuItem[];
  childCount: number;
  collapsed: boolean;
  hiddenUnread: boolean;
  onToggleChildren?: () => void;
  onOpen: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  const unread = row.lastSeq > (row.read || 0);

  return (
    <Menu>
      <MenuContextTrigger
        render={
          <div
            ref={rowRef}
            className={sub ? "navrow sub" : "navrow"}
            data-highlighted={highlighted ? "true" : undefined}
          />
        }
      >
        <button
          type="button"
          className="navrow-main"
          aria-current={active ? "page" : undefined}
          onClick={onOpen}
        >
          <ChatTypeIcon row={row} sub={sub} />
          <span className="truncate">
            {row.title}
            {projectTitle && <small className="nav-project">{projectTitle}</small>}
          </span>
        </button>
        <div className="navrow-meta">
          {row.pinned && (
            <Pin className="nav-pin" aria-label="已置顶" />
          )}
          {(unread || (collapsed && hiddenUnread)) && <i aria-label="有未读消息" />}
          {childCount > 0 && onToggleChildren && (
            <Button
              size="icon"
              variant="ghost"
              className="nav-collapse"
              aria-expanded={!collapsed}
              aria-label={collapsed ? "展开子聊天" : "收起子聊天"}
              onClick={onToggleChildren}
            >
              {collapsed && <span className="nav-child-count">{childCount}</span>}
              <ChevronDown
                className={collapsed ? "is-collapsed" : undefined}
                aria-hidden="true"
              />
            </Button>
          )}
          <MenuTrigger
            render={
              <Button
                size="icon"
                variant="ghost"
                className="nav-more"
                aria-label={row.title + "菜单"}
              />
            }
          >
            <Ellipsis />
          </MenuTrigger>
        </div>
      </MenuContextTrigger>
      <MenuContent
        className="menu"
        align="end"
        sideOffset={6}
        collisionPadding={10}
      >
        {items.map((item) => (
          <SdkMenuItem
            key={item.id || item.label}
            value={item.id || item.label}
            data-variant={item.danger ? "destructive" : "default"}
            onSelect={item.onClick}
          >
            {item.icon}
            <span className="min-w-0">{item.label}</span>
          </SdkMenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function WorkspaceNav({
  work,
  toggle,
  menu,
}: {
  work: Workspace;
  toggle: () => void;
  menu: (row: Item) => MenuItem[];
}) {
  const { data, chat, go, show, create } = work;
  const [term, setTerm] = useState("");
  const [projectId, filterProject] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed);
  const [highlightIndex, setHighlightIndex] = useState(-1);

  const query = term.trim().toLocaleLowerCase();
  const projects = new Map(data.projects.map((p) => [p.id, p.title]));
  const { roots, children, flat } = buildChatTree(data.chats, {
    projectId,
    query,
    collapsed,
  });

  const activeHighlight =
    highlightIndex >= 0 && highlightIndex < flat.length
      ? flat[highlightIndex].id
      : query && flat.length
        ? flat[0].id
        : undefined;

  function toggleCollapsed(id: string) {
    setCollapsed((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(collapsedStorageKey, JSON.stringify(next));
      } catch {
        // Ignore storage quota or private mode errors.
      }
      return next;
    });
  }

  function openChat(id: string) {
    setTerm("");
    setHighlightIndex(-1);
    go(id);
  }

  function entry(row: Item, sub = false) {
    const kids = sub ? [] : (children.get(row.id) ?? []);
    const isCollapsed = !!collapsed[row.id];
    const hiddenUnread = kids.some((k) => k.lastSeq > (k.read || 0));
    const projectTitle =
      row.projectId !== defaultProjectId ? projects.get(row.projectId) : undefined;

    return (
      <div key={row.id} className="nav-branch">
        <NavRow
          row={row}
          sub={sub}
          active={row.id === chat.id}
          highlighted={activeHighlight === row.id}
          projectTitle={projectTitle}
          items={menu(row)}
          childCount={kids.length}
          collapsed={isCollapsed}
          hiddenUnread={hiddenUnread}
          onToggleChildren={kids.length ? () => toggleCollapsed(row.id) : undefined}
          onOpen={() => openChat(row.id)}
        />
        {kids.length > 0 && !isCollapsed && (
          <div className="nav-children" data-suo-slot="nav-children">
            {kids.map((child) => entry(child, true))}
          </div>
        )}
      </div>
    );
  }

  return (
    <aside className="sidebar" aria-label="聊天列表">
      <header className="brand">
        <button
          type="button"
          className="brand-home"
          aria-label="前往主对话"
          onClick={() => openChat("main")}
        >
          <img src="/mark.svg" alt="" width="22" height="22" />
          <strong>
            梭 <span>Suo</span>
          </strong>
        </button>
        <IconButton label="收起侧栏" onClick={toggle}>
          <PanelLeftClose />
        </IconButton>
      </header>
      <Button
        className="new-chat"
        aria-label="在侧栏新建聊天"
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
          onValueChange={(next) => {
            setTerm(next);
            setHighlightIndex(next.trim() ? 0 : -1);
          }}
          onBlur={() => setHighlightIndex(-1)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" && flat.length) {
              event.preventDefault();
              setHighlightIndex((i) => (i + 1) % flat.length);
              return;
            }
            if (event.key === "ArrowUp" && flat.length) {
              event.preventDefault();
              setHighlightIndex((i) => (i <= 0 ? flat.length - 1 : i - 1));
              return;
            }
            if (event.key === "Escape" && term) {
              event.stopPropagation();
              setTerm("");
              setHighlightIndex(-1);
              return;
            }
            if (event.key === "Enter" && flat.length) {
              event.preventDefault();
              const target =
                highlightIndex >= 0 && highlightIndex < flat.length
                  ? flat[highlightIndex]
                  : flat[0];
              openChat(target.id);
            }
          }}
        />
        {term && (
          <IconButton
            label="清空筛选"
            onClick={() => {
              setTerm("");
              setHighlightIndex(-1);
            }}
          >
            <X />
          </IconButton>
        )}
      </div>
      <div className="chat-caption">
        <span>{query ? `匹配的聊天 (${roots.length})` : "最近聊天"}</span>
        <RadioMenu
          label="按项目筛选"
          value={projectId || "all"}
          align="end"
          change={(v) => {
            filterProject(v === "all" ? "" : v);
            setHighlightIndex(-1);
          }}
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
      <div className="chatlist">
        {roots.map((row) => entry(row))}
        {query && !roots.length && (
          <p className="chat-empty">没有匹配的聊天</p>
        )}
        {query && (
          <Button
            className="search-history"
            variant="ghost"
            size="sm"
            onClick={() => {
              setTerm("");
              setHighlightIndex(-1);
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
  );
}
