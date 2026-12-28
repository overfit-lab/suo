import { defaultProjectId } from "../../../../packages/contracts/project";
import { QuotaGlance } from "./QuotaGlance";
import { memo, useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  CircleCheckBig,
  Ellipsis,
  FileStack,
  FolderOpen,
  GitBranch,
  Layers,
  MessageCircle,
  MessagesSquare,
  Moon,
  NotebookPen,
  PanelLeftClose,
  Pencil,
  Pin,
  Search,
  Sparkles,
  SquarePen,
  Sun,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem as SdkMenuItem,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import { destinations, viewTitle, type ViewId } from "../api/destinations";
import { RadioMenu, IconButton, type MenuItem } from "../components/Actions";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  action,
  api,
  botDisplayName,
  chatDisplayTitle,
  refresh,
  type Item,
} from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { askValue, confirmChoice } from "../components/Decision";
import type { Workspace } from "../main";
import { buildChatTree } from "../chat/chatList";
import { getCollapsedChats, removeDraft, setCollapsedChats } from "../api/storage";

const sidebarModules: { id: ViewId; icon: typeof CircleCheckBig }[] = [
  { id: "tasks", icon: CircleCheckBig },
  { id: "calendar", icon: CalendarDays },
  { id: "memory", icon: NotebookPen },
  { id: "tree", icon: Workflow },
  { id: "skills", icon: Sparkles },
  { id: "files", icon: FileStack },
];

export function buildPageMenu(show: Workspace["show"]): MenuItem[] {
  return destinations
    .filter((page) => page.group !== "internal")
    .map(({ title, icon: Icon, group, id }) => ({
      group,
      label: title,
      icon: <Icon />,
      onClick: () => show(id),
    }));
}

export function buildChatMenu(work: Workspace) {
  const { chat, go, edit, create } = work;
  return function menu(row: Item) {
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
    if (!row.archived && row.visibility === "private") {
      if (row.lastSeq > (row.contextStart ?? 0))
        items.push({
          label: "从最新消息分叉",
          icon: <GitBranch />,
          onClick: () =>
            void create({
              sourceConversationId: row.id,
              throughSeq: row.lastSeq,
            }),
        });
      items.push({
        label: "创建空白分叉",
        icon: <MessagesSquare />,
        onClick: () => void create({ sourceConversationId: row.id }),
      });
    }
    if (row.parentId || row.background)
      items.push({
        label: "转到前台",
        icon: <ArrowUpRight />,
        onClick: () => {
          void edit({ parentId: null, background: false }, row);
          go(row.id);
        },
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
            removeDraft(row.id);
            if (chat?.id === row.id) go("main");
            void refresh(keysForDomains("shell"));
          },
        },
      );
    return items;
  };
}

function ChatTypeIcon({ row, sub }: { row: Item; sub: boolean }) {
  if (row.id === "main")
    return <img src="/mark.svg" alt="" width={16} height={16} />;
  if (row.parentId) return <GitBranch aria-hidden="true" />;
  if (sub) return <Layers aria-hidden="true" />;
  return <MessageCircle aria-hidden="true" />;
}

function NavRow({
  row,
  displayTitle,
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
  displayTitle: string;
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
            {displayTitle}
            {projectTitle && (
              <small className="nav-project">{projectTitle}</small>
            )}
          </span>
        </button>
        <div className="navrow-meta">
          {row.pinned && <Pin className="nav-pin" aria-label="已置顶" />}
          {(unread || (collapsed && hiddenUnread)) && (
            <i aria-label="有未读消息" />
          )}
          {childCount > 0 && onToggleChildren && (
            <Button
              size="icon"
              variant="ghost"
              className="nav-collapse"
              aria-expanded={!collapsed}
              aria-label={collapsed ? "展开分叉" : "收起分叉"}
              onClick={onToggleChildren}
            >
              {collapsed && (
                <span className="nav-child-count">{childCount}</span>
              )}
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

export const WorkspaceNav = memo(function WorkspaceNav({
  work,
  toggle,
  menu,
}: {
  work: Workspace;
  toggle: () => void;
  menu: (row: Item) => MenuItem[];
}) {
  const { data, chat, panel, theme, go, show, create } = work;
  const isDark = theme === "dark";
  const [term, setTerm] = useState("");
  const [projectId, filterProject] = useState("");
  const [collapsed, setCollapsed] =
    useState<Record<string, boolean>>(getCollapsedChats);
  const [highlightIndex, setHighlightIndex] = useState(-1);

  const query = term.trim().toLocaleLowerCase();
  const projects = new Map(data.projects.map((p) => [p.id, p.title]));
  const { roots, children, flat } = buildChatTree(data.conversations, {
    projectId,
    query,
    collapsed,
  });
  const mainRow = !query
    ? data.conversations.find((row) => row.id === "main" && !row.archived)
    : undefined;
  const recentRoots = mainRow
    ? roots.filter((row) => row.id !== mainRow.id)
    : roots;

  const activeHighlight =
    highlightIndex >= 0 && highlightIndex < flat.length
      ? flat[highlightIndex].id
      : query && flat.length
        ? flat[0].id
        : undefined;

  function toggleCollapsed(id: string) {
    setCollapsed((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      setCollapsedChats(next);
      return next;
    });
  }

  function openChat(id: string) {
    setTerm("");
    setHighlightIndex(-1);
    go(id);
  }

  function entry(row: Item, sub = false) {
    const kids = children.get(row.id) ?? [];
    const isCollapsed = !!collapsed[row.id];
    const hiddenUnread = kids.some((k) => k.lastSeq > (k.read || 0));
    const projectTitle =
      row.projectId !== defaultProjectId
        ? projects.get(row.projectId)
        : undefined;

    return (
      <div key={row.id} className="nav-branch">
        <NavRow
          row={row}
          displayTitle={chatDisplayTitle(row, data.preferences)}
          sub={sub}
          active={!panel && row.id === chat.id}
          highlighted={activeHighlight === row.id}
          projectTitle={projectTitle}
          items={menu(row)}
          childCount={kids.length}
          collapsed={isCollapsed}
          hiddenUnread={hiddenUnread}
          onToggleChildren={
            kids.length ? () => toggleCollapsed(row.id) : undefined
          }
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
          aria-label={`前往 ${botDisplayName(data.preferences)}`}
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
      {mainRow && (
        <div className="sidebar-main-chat" data-suo-slot="sidebar-main-chat">
          {entry(mainRow)}
        </div>
      )}
      <nav className="sidebar-modules" aria-label="功能模块">
        {sidebarModules.map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className="sidebar-module"
            aria-current={panel === id ? "page" : undefined}
            onClick={() => void show(id)}
          >
            <Icon aria-hidden="true" />
            <span>{viewTitle(id)}</span>
            {id === "tasks" && data.activeTaskCount > 0 && (
              <span className="sidebar-module-badge">
                {data.activeTaskCount}
              </span>
            )}
          </button>
        ))}
      </nav>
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
        {recentRoots.map((row) => entry(row))}
        {query && !recentRoots.length && (
          <p className="chat-empty">没有匹配的聊天</p>
        )}
        {!query && !recentRoots.length && (
          <p className="chat-empty">暂无其他聊天</p>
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
      <footer className="sidebar-footer">
        <Button
          className="archive-link"
          variant="ghost"
          size="sm"
          aria-current={panel === "archive" ? "page" : undefined}
          onClick={() => show("archive")}
        >
          <Archive />
          {viewTitle("archive")}
        </Button>
        <div className="sidebar-footer-actions">
          <IconButton
            label={isDark ? "切换到浅色外观" : "切换到深色外观"}
            onClick={() =>
              void action(chat.id, "config", {
                values: { theme: isDark ? "light" : "dark" },
              })
            }
          >
            {isDark ? <Sun /> : <Moon />}
          </IconButton>
          <QuotaGlance />
        </div>
      </footer>
    </aside>
  );
});
