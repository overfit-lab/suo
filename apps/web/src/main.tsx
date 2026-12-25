import { useChatDraft } from "./chat/useChatDraft";
import { useNavigation } from "./shell/useNavigation";
import { useEvents } from "./api/useEvents";
import { useShell } from "./api/queries";
import { Sheet, SheetContent, SheetTitle } from "./components/ui/sheet";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { lazy, Suspense, useRef, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Button } from "./components/ui/button";
import { api, query, flash, type Item, type ShellSnapshot } from "./api/api";
import { conversationPatchPayload } from "../../../packages/contracts/http.ts";
import type { ConversationPatch } from "../../../packages/contracts/http.ts";
import { Chat } from "./chat/Chat";
import { DecisionHost } from "./components/Decision";
import "./styles/styles.css";
import "./settings/projects.css";
import { navigation } from "./shell/Navigation";
import { TopBar } from "./shell/TopBar";
import { getSidebar, setSidebar } from "./api/storage";
import { useResolvedTheme, type ResolvedTheme } from "./styles/theme";

const loadPanel = () =>
  import("./shell/Panel").then((mod) => ({ default: mod.Panel }));
const Panel = lazy(loadPanel);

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
function focusSheet(event: Event) {
  event.preventDefault();
  if (event.target instanceof HTMLElement) event.target.focus();
}

function App() {
  const { data, error, refetch } = useShell();
  const [mobile, drawer] = useState(false),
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
  async function create(opts: any = {}) {
    draft.open(opts);
  }
  async function edit(changes: ConversationPatch, row = chat) {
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
  }
  function toggle() {
    if (matchMedia("(max-width: 760px)").matches) drawer(!mobile);
    else {
      const next = collapsed ? "open" : "closed";
      setSidebar(next);
      setSide(next);
    }
  }
  const shortcuts = useRef({
    escape: () => {},
    search: () => {},
    create: () => {},
    toggle: () => {},
  });
  shortcuts.current = {
    escape: () => {
      if (mobile) drawer(false);
      else if (panel) void back();
    },
    search: () => void show("search"),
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
  if (data && !chat)
    return (
      <div className="app-status">
        <h1>此聊天已不可用</h1>
        <p>请检查链接或选择其他聊天。</p>
        <Button onClick={() => go("main")}>返回主对话</Button>
      </div>
    );
  if (!data || !chat)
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
  const workspace: Workspace = {
    draft,
    data,
    theme,
    inlineApprovals: data.approvals.filter(
      (row) => row.conversationId === chat.id,
    ),
    chat,
    ...nav,
    edit,
    create,
    section: route.section,
    provider: route.provider,
    target: route.message,
  };
  const { sidebar, pageMenu, menu } = navigation(workspace, toggle);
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
            className="navigation-sheet"
            onOpenAutoFocus={focusSheet}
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
          chatMenu={menu}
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
    </div>
  );
}
function mount() {
  addEventListener("unhandledrejection", (event) => {
    flash(event.reason?.message || "操作未完成");
  });
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={query}>
      <TooltipProvider delayDuration={500}>
        <App />
      </TooltipProvider>
      <DecisionHost />
      <Toaster duration={3000} />
    </QueryClientProvider>,
  );
}
mount();
