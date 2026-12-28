import { useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Moon,
  Search,
  Settings2,
  Sun,
} from "lucide-react";
import { InboxPopover } from "../inbox/InboxPopover";
import { NeedsYouPopover } from "../inbox/NeedsYouPopover";
import { Dropdown, IconButton, type MenuItem } from "../components/Actions";
import { Button } from "../components/ui/button";
import {
  action,
  botDisplayName,
  chatDisplayTitle,
  type Item,
} from "../api/api";
import type { Workspace } from "../main";

const chatScopedPanels = new Set(["memory", "tasks", "files"]);

export function TopBar({
  work,
  online,
  collapsed,
  toggle,
  pageMenu,
  chatMenu,
  onOpenPalette,
}: {
  work: Workspace;
  online: boolean;
  collapsed: boolean;
  toggle: () => void;
  pageMenu: MenuItem[];
  chatMenu: (row: Item) => MenuItem[];
  onOpenPalette: () => void;
}) {
  const { chat, panel, title, show, back, backLabel } = work;
  const [inboxOpen, setInboxOpen] = useState(false);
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
  const isChatScoped = !!panel && chatScopedPanels.has(panel);
  const botName = botDisplayName(work.data.preferences);
  const chatTitle = chatDisplayTitle(chat, work.data.preferences);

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
                title="导航与聊天 (Ctrl B)"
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
                  <span>{title}</span>
                  <ChevronDown />
                </Button>
              </Dropdown>
              {isChatScoped && (
                <span className="topbar-scope-hint truncate">
                  {chatTitle}
                </span>
              )}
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
              title="导航与聊天 (Ctrl B)"
              className="pill-island brand-pill opener"
              onClick={toggle}
            >
              <img src="/mark.svg" alt="" width="18" height="18" />
              <span className="brand-name">{botName}</span>
              <ChevronRight className="pill-crumb" aria-hidden="true" />
            </Button>
            {chat.id === "new" ? (
              <span className="pill-island chat-pill chat-title">
                {chatTitle}
              </span>
            ) : (
              <Dropdown items={chatMenu(chat)} align="start">
                <Button
                  variant="plain"
                  size="plain"
                  className="pill-island chat-pill chat-title"
                  aria-label={`当前聊天选项 · ${chatTitle}`}
                >
                  <span className="truncate">{chatTitle}</span>
                  <ChevronDown />
                </Button>
              </Dropdown>
            )}
            {chat.id !== "new" && (chat.parentId || chat.background) && (
              <Button
                variant="plain"
                size="plain"
                className="pill-island back-chat"
                title="将此子会话提升为顶层前台对话"
                onClick={() =>
                  void work.edit({ parentId: null, background: false }, chat)
                }
              >
                <ArrowUpRight />
                <span>转到前台</span>
              </Button>
            )}
          </>
        )}
      </div>
      <div className="topbar-right">
        {!online && (
          <div role="status" className="pill-island status-pill warning">
            <span className="status-dot" aria-hidden="true" />
            <span>重连中…</span>
          </div>
        )}
        <NeedsYouPopover work={work} />
        <Button
          variant="plain"
          size="plain"
          className="pill-island palette-trigger"
          aria-label="快速跳转与搜索"
          title="快速跳转与搜索 (Ctrl K)"
          onClick={onOpenPalette}
        >
          <Search aria-hidden="true" />
          <span className="palette-trigger-label">快速跳转</span>
          <kbd>Ctrl K</kbd>
        </Button>
        <nav className="pill-island action-capsule" aria-label="快捷导航">
          <InboxPopover
            work={work}
            open={inboxOpen}
            onOpenChange={setInboxOpen}
          />
          <IconButton
            label="打开设置"
            className="capsule-nav"
            aria-current={panel === "settings" ? "page" : undefined}
            onClick={() => show("settings")}
          >
            <Settings2 />
          </IconButton>
          <Dropdown items={overflowMenu}>
            <Button variant="ghost" size="icon" aria-label="更多" title="更多">
              <Ellipsis />
            </Button>
          </Dropdown>
        </nav>
      </div>
    </header>
  );
}
