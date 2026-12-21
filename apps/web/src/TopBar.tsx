import { useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleCheckBig,
  Ellipsis,
  MessageCircle,
  Moon,
  Search,
  Settings2,
  Sparkles,
  SquarePen,
  Sun,
  Workflow,
} from "lucide-react";
import { canChooseProject } from "../../../packages/contracts/project";
import { ProjectPicker } from "./ProjectPicker";
import { InboxPopover } from "./InboxPopover";
import { Dropdown, IconButton, type MenuItem } from "./components/Actions";
import { Button } from "./components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./components/ui/popover";
import { action, ended, type Item } from "./api";
import type { Workspace } from "./main";

const capsuleLinks = [
  { title: "日程", icon: CalendarDays },
  { title: "任务", icon: CircleCheckBig },
  { title: "行为树", icon: Workflow },
  { title: "技能", icon: Sparkles },
] as const;

export function TopBar({
  work,
  online,
  collapsed,
  toggle,
  pageMenu,
  chatMenu,
}: {
  work: Workspace;
  online: boolean;
  collapsed: boolean;
  toggle: () => void;
  pageMenu: MenuItem[];
  chatMenu: (row: Item) => MenuItem[];
}) {
  const { data, chat, panel, go, show, back, backLabel, create } = work;
  const [chatsOpen, setChatsOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const otherApprovals = data.approvals.length - work.inlineApprovals.length;
  const activeChats = data.chats.filter((row) => !row.archived);
  const activeTasks = data.tasks.filter((task) => !ended(task)).length;
  const isDark = work.theme === "dark";
  const toggleTheme = () => {
    const next = isDark ? "light" : "dark";
    void action(chat.id, "config", { values: { theme: next } });
  };
  const overflowMenu: MenuItem[] = [
    ...pageMenu,
    {
      label: isDark ? "切换到浅色外观" : "切换到深色外观",
      icon: isDark ? <Sun /> : <Moon />,
      onClick: toggleTheme,
    },
  ];

  return (
    <header className={`topbar ${panel ? "is-page" : ""}`}>
      <div className="topbar-left">
        {panel ? (
          <>
            <div className="pill-island brand-pill">
              <Button
                variant="plain"
                size="plain"
                className="brand-mark-btn"
                aria-label="展开侧栏"
                title="所有聊天"
                onClick={toggle}
              >
                <img src="/mark.svg" alt="" width="18" height="18" />
              </Button>
              <ChevronRight className="pill-crumb" aria-hidden="true" />
              <Dropdown items={pageMenu} align="start">
                <Button
                  variant="ghost"
                  className="chat-title"
                  aria-label="切换页面"
                >
                  <span>{panel}</span>
                  <ChevronDown />
                </Button>
              </Dropdown>
            </div>
            <Button
              variant="plain"
              size="plain"
              className="pill-island back-chat"
              onClick={back}
            >
              <ArrowLeft />
              <span>{backLabel}</span>
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="plain"
              size="plain"
              aria-label="展开侧栏"
              aria-expanded={!collapsed}
              title="所有聊天 (Ctrl B)"
              className="pill-island brand-pill opener"
              onClick={toggle}
            >
              <img src="/mark.svg" alt="" width="18" height="18" />
              <span className="brand-name">梭</span>
              <ChevronRight className="pill-crumb" aria-hidden="true" />
            </Button>
            {chat.id === "new" ? (
              <span className="pill-island chat-pill chat-title">
                {chat.title}
              </span>
            ) : (
              <Dropdown items={chatMenu(chat)} align="start">
                <Button
                  variant="plain"
                  size="plain"
                  className="pill-island chat-pill chat-title"
                  aria-label={`当前聊天选项 · ${chat.title}`}
                >
                  <span className="truncate">{chat.title}</span>
                  <ChevronDown />
                </Button>
              </Dropdown>
            )}
            {chat.id !== "main" && !canChooseProject(chat) && (
              <ProjectPicker work={work} position="header" />
            )}
          </>
        )}
      </div>
      <div className="topbar-right">
        {!online ? (
          <div role="status" className="pill-island status-pill warning">
            <span className="status-dot" aria-hidden="true" />
            <span>重连中…</span>
          </div>
        ) : !panel && otherApprovals > 0 ? (
          <Button
            variant="plain"
            size="plain"
            className="pill-island status-pill attention"
            onClick={() => setInboxOpen(true)}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>待审批: {otherApprovals}</span>
          </Button>
        ) : (
          <Popover open={chatsOpen} onOpenChange={setChatsOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="plain"
                size="plain"
                className="pill-island status-pill"
                aria-label="查看活跃聊天"
              >
                <span className="status-dot" aria-hidden="true" />
                <span className="status-label">活跃聊天: </span>
                <span>{activeChats.length}</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={8}
              className="topbar-popover active-chats-popover"
            >
              <div className="topbar-popover-header">
                <span>活跃聊天 ({activeChats.length})</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => {
                    setChatsOpen(false);
                    toggle();
                  }}
                >
                  全部聊天
                </Button>
              </div>
              <div className="topbar-popover-list">
                {activeChats.slice(0, 10).map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    className="active-chat-item"
                    aria-current={
                      !panel && row.id === chat.id ? "page" : undefined
                    }
                    onClick={() => {
                      setChatsOpen(false);
                      go(row.id);
                    }}
                  >
                    <MessageCircle className="size-3.5 text-muted-foreground shrink-0" />
                    <span className="truncate">{row.title}</span>
                    {row.lastSeq > (row.read || 0) && <i />}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}
        <nav className="pill-island action-capsule" aria-label="快捷导航">
          {capsuleLinks.map(({ title, icon: Icon }) => (
            <IconButton
              key={title}
              label={"打开" + title}
              className="capsule-nav"
              aria-current={panel === title ? "page" : undefined}
              onClick={() => show(title)}
            >
              <Icon />
              {title === "任务" && activeTasks > 0 && (
                <span className="capsule-dot" aria-hidden="true" />
              )}
            </IconButton>
          ))}
          <InboxPopover
            work={work}
            open={inboxOpen}
            onOpenChange={setInboxOpen}
          />
          <span className="pill-sep" aria-hidden="true" />
          <IconButton
            label="另开聊天"
            className="quick-chat"
            onClick={() => create()}
          >
            <SquarePen />
          </IconButton>
          <IconButton
            label="打开搜索"
            className="capsule-nav"
            aria-current={panel === "搜索" ? "page" : undefined}
            onClick={() => show("搜索")}
          >
            <Search />
          </IconButton>
          <IconButton
            label="打开设置"
            className="capsule-nav"
            aria-current={panel === "设置" ? "page" : undefined}
            onClick={() => show("设置")}
          >
            <Settings2 />
          </IconButton>
          <Dropdown items={overflowMenu}>
            <Button
              variant="ghost"
              size="icon"
              aria-label="更多"
              title="更多"
            >
              <Ellipsis />
            </Button>
          </Dropdown>
        </nav>
      </div>
    </header>
  );
}
