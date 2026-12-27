import { useChatDraft } from "./chat/useChatDraft";
import { useNavigation } from "./shell/useNavigation";
import { useEvents } from "./api/useEvents";
import { useShell } from "./api/queries";
import { Sheet, SheetContent, SheetTitle } from "./components/ui/sheet";
import { Toaster } from "./components/ui/sonner";
import { lazy, Suspense, useCallback, useMemo, useRef, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Button } from "./components/ui/button";
import {
  api,
  botDisplayName,
  query,
  flash,
  type Item,
  type ShellSnapshot,
} from "./api/api";
import { conversationPatchPayload } from "../../../packages/contracts/http.ts";
import type { ConversationPatch } from "../../../packages/contracts/http.ts";
import { Chat } from "./chat/Chat";
import { DecisionHost } from "./components/Decision";
import "./styles/styles.css";
import "./settings/projects.css";
import { buildChatMenu, buildPageMenu, WorkspaceNav } from "./shell/Navigation";
import { TopBar } from "./shell/TopBar";
import { getSidebar, setSidebar } from "./api/storage";
import { useResolvedTheme, type ResolvedTheme } from "./styles/theme";

const loadPanel = () =>
  import("./shell/Panel").then((mod) => ({ default: mod.Panel }));
const Panel = lazy(loadPanel);
const CommandPalette = lazy(() =>
  import("./shell/CommandPalette").then((mod) => ({
    default: mod.CommandPalette,
  })),
);

function preloadPages() {
  void loadPanel();
  void import("./settings/Settings");
  void import("./tree/BehaviorTree");
}

export interface Workspace extends Omit<
  ReturnType<typeof useNavigation>,
  "route"
> {
  draft: ReturnType<typeof useChatDraft>;
  data: ShellSnapshot;
  theme: ResolvedTheme;
  inlineApprovals: Item[];
  chat: Item;
  section: string;
  provider: string;
  edit: (changes: ConversationPatch, row?: Item) => Promise<void>;
  create: (opts?: any) => Promise<void>;
  target: string;
}

function App() {
  const { data, error, refetch } = useShell();
  const [mobile, drawer] = useState(false),
    [paletteOpen, setPaletteOpen] = useState(false),
    [side, setSide] = useState<string | undefined>(getSidebar()),
    [online, connect] = useState(false);
  const collapsed = side ? side === "closed" : true;
  const { route, ...nav } = useNavigation(() => {
    drawer(false);
  });
  const { panel, title, go, show, back } = nav;
  const draft = useChatDraft(data, go, nav.finishDraft);
  const chat =
    nav.chatId === "new"
      ? draft.chat
      : data?.conversations.find((row) => row.id === nav.chatId) ??
        (route.chatId ? undefined : data?.conversations[0]);
  const create = useCallback(
    async (opts: any = {}) => {
      draft.open(opts);
    },
    [draft],
  );
  const edit = useCallback(
    async (changes: ConversationPatch, row = chat) => {
      if (!row) return;
      if (row.id === "new") {
        draft.edit(changes);
        return;
      }
      await api<Item>(
        "conversations/" + row.id,
        conversationPatchPayload(changes, row),
        "PATCH",
      );
      await refetch();
      if (changes.archived && row.id === chat?.id) go("main");
    },
    [chat, draft, go, refetch],
  );
  const toggle = useCallback(() => {
    if (matchMedia("(max-width: 760px)").matches) drawer((open) => !open);
    else {
      setSide((prev) => {
        const isClosed = prev ? prev === "closed" : true;
        const next = isClosed ? "open" : "closed";
        setSidebar(next);
        return next;
      });
    }
  }, []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const pageMenu = useMemo(() => buildPageMenu(show), [show]);
  const shortcuts = useRef({
    escape: () => {},
    search: () => {},
    create: () => {},
    toggle: () => {},
  });
  shortcuts.current = {
    escape: () => {
      if (paletteOpen) setPaletteOpen(false);
      else if (mobile) drawer(false);
      else if (panel) void back();
    },
    search: () => setPaletteOpen((open) => !open),
    create: () => void create(),
    toggle,
  };
  useEvents(data, connect);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      )
        return;
      if (event.key === "Escape") shortcuts.current.escape();
      if (event.ctrlKey || event.metaKey) {
        if (event.key === "k") {
          event.preventDefault();
          shortcuts.current.search();
        }
        if (event.key === "n") {
          event.preventDefault();
          shortcuts.current.create();
        }
        if (event.key === "b") {
          event.preventDefault();
          shortcuts.current.toggle();
        }
      }
    };
    addEventListener("keydown", keys);
    return () => {
      removeEventListener("keydown", keys);
    };
  }, []);
  useEffect(() => {
    const phone = matchMedia("(max-width: 760px)");
    function updateLayout() {
      if (!phone.matches) drawer(false);
    }
    phone.addEventListener("change", updateLayout);
    return () => {
      phone.removeEventListener("change", updateLayout);
    };
  }, []);
  useEffect(() => {
    const idle =
      typeof requestIdleCallback === "function"
        ? requestIdleCallback(preloadPages)
        : window.setTimeout(preloadPages, 400);
    return () => {
      if (typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
      else clearTimeout(idle);
    };
  }, []);
  const theme = useResolvedTheme(data?.preferences.theme);
  useEffect(() => {
    document.title = chat ? (title || chat.title) + " · 梭" : "梭";
  }, [title, chat?.title]);
  const inlineApprovals = useMemo(
    () =>
      data && chat
        ? data.approvals.filter((row) => row.conversationId === chat.id)
        : [],
    [data, chat],
  );
  const workspace = useMemo<Workspace | undefined>(
    () =>
      data && chat
        ? {
            draft,
            data,
            theme,
            inlineApprovals,
            chat,
            ...nav,
            edit,
            create,
            section: route.section,
            provider: route.provider,
            target: route.message,
          }
        : undefined,
    [
      draft,
      data,
      theme,
      inlineApprovals,
      chat,
      nav,
      edit,
      create,
      route.section,
      route.provider,
      route.message,
    ],
  );
  const chatMenu = useMemo(
    () => (workspace ? buildChatMenu(workspace) : undefined),
    [workspace],
  );
  if (data && !chat)
    return (
      <div className="app-status">
        <h1>此聊天已不可用</h1>
        <p>请检查链接或选择其他聊天。</p>
        <Button onClick={() => go("main")}>
          返回{botDisplayName(data.preferences)}
        </Button>
      </div>
    );
  if (!data || !chat || !workspace || !chatMenu)
    return (
      <div className="app-status">
        <img src="/mark.svg" alt="" width={46} />
        <h1>梭 · Suo</h1>
        {error ? (
          <>
            <p>{error.message}</p>
            <p>请检查梭的本机服务是否正在运行。</p>
            <Button onClick={() => refetch()}>重新连接</Button>
          </>
        ) : (
          <p>正在打开个人空间…</p>
        )}
      </div>
    );
  const sidebar = (
    <WorkspaceNav work={workspace} toggle={toggle} menu={chatMenu} />
  );
  return (
    <div
      className={`shell ${collapsed ? "closed" : ""}`}
      data-view={title || "聊天"}
    >
      {mobile ? (
        <Sheet open onOpenChange={drawer}>
          <SheetContent
            aria-describedby={undefined}
            side="left"
            initialFocus="content"
            className="navigation-sheet"
            showCloseButton={false}
          >
            <SheetTitle className="sr-only">聊天导航</SheetTitle>
            {sidebar}
          </SheetContent>
        </Sheet>
      ) : (
        sidebar
      )}
      <main className={panel ? "page-mode" : ""}>
        <TopBar
          work={workspace}
          online={online}
          collapsed={collapsed}
          toggle={toggle}
          pageMenu={pageMenu}
          chatMenu={chatMenu}
          onOpenPalette={openPalette}
        />
        <Chat {...workspace} key={chat.id} />
        {panel && (
          <Suspense
            fallback={
              <div role="status" className="page-content">
                正在打开{title}…
              </div>
            }
          >
            <Panel
              {...workspace}
              chat={
                chat.id === "new"
                  ? data.conversations.find((c) => c.id === "main")!
                  : chat
              }
            />
          </Suspense>
        )}
      </main>
      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            work={workspace}
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
          />
        </Suspense>
      )}
    </div>
  );
}
function mount() {
  addEventListener("unhandledrejection", (event) => {
    flash(event.reason?.message || "操作未完成");
  });
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={query}>
      <App />
      <DecisionHost />
      <Toaster duration={3000} />
    </QueryClientProvider>,
  );
}
mount();
