import { useChatDraft } from "./useChatDraft";
import { useNavigation } from "./useNavigation";
import { useEvents } from "./useEvents";
import { Sheet, SheetContent, SheetTitle } from "./components/ui/sheet";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { lazy, Suspense, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Button } from "./components/ui/button";
import { api, query, flash, type Item, type Snapshot } from "./api";
import { Chat } from "./Chat";
import { DecisionHost } from "./components/Decision";
import "./styles.css";
import { navigation } from "./Navigation";
import { TopBar } from "./TopBar";
import { useResolvedTheme, type ResolvedTheme } from "./theme";

const loadPanel = () =>
  import("./Panel").then((mod) => ({ default: mod.Panel }));
const Panel = lazy(loadPanel);

function preloadPages() {
  void loadPanel();
  void import("./Settings");
  void import("./BehaviorTree");
}

export interface Workspace extends Omit<
  ReturnType<typeof useNavigation>,
  "route"
> {
  draft: ReturnType<typeof useChatDraft>;
  data: Snapshot;
  theme: ResolvedTheme;
  inlineApprovals: Item[];
  chat: Item;
  section: string;
  provider: string;
  edit: (changes: any, row?: Item) => Promise<void>;
  create: (opts?: any) => Promise<void>;
  target: string;
}
function focusSheet(event: Event) {
  event.preventDefault();
  if (event.target instanceof HTMLElement) event.target.focus();
}

function App() {
  const { data, error, refetch } = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api<Snapshot>("bootstrap"),
    refetchInterval: 35000,
  });
  const [mobile, drawer] = useState(false),
    [side, setSide] = useState<string | undefined>(localStorage.side),
    [online, connect] = useState(false);
  const collapsed = side ? side === "closed" : true;
  const { route, ...nav } = useNavigation(() => {
    drawer(false);
  });
  const { panel, go, show, back } = nav;
  const draft = useChatDraft(data, go, nav.finishDraft);
  const chat =
    nav.chatId === "new"
      ? draft.chat
      : data?.chats.find((row) => row.id === nav.chatId) ??
        (route.chatId ? undefined : data?.chats[0]);
  async function create(opts: any = {}) {
    if (opts.mode !== "fork" && !opts.prompt) return draft.open(opts);
    const row = await api("conversations", opts);
    await refetch();
    go(row.id);
  }
  async function edit(changes: any, row = chat) {
    if (!row) return;
    if (row.id === "new") return draft.edit(changes);
    await api(
      "conversations/" + row.id,
      "backend" in changes &&
        Object.keys(changes).every((key) =>
          ["backend", "model", "effort", "permission"].includes(key),
        )
        ? { ...changes, expectedAgentRevision: row.agentRevision ?? 0 }
        : { ...changes, expectedRevision: row.revision },
      "PATCH",
    );
    await refetch();
    if (changes.archived && row.id === chat?.id) go("main");
  }
  function toggle() {
    if (matchMedia("(max-width: 760px)").matches) drawer(!mobile);
    else {
      localStorage.side = collapsed ? "open" : "closed";
      setSide(localStorage.side);
    }
  }
  useEvents(data, connect, refetch);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      )
        return;
      if (event.key === "Escape") {
        if (mobile) drawer(false);
        else if (panel) back();
      }
      if (event.ctrlKey || event.metaKey) {
        if (event.key === "k") {
          event.preventDefault();
          show("搜索");
        }
        if (event.key === "n") {
          event.preventDefault();
          void create();
        }
        if (event.key === "b") {
          event.preventDefault();
          toggle();
        }
      }
    };
    addEventListener("keydown", keys);
    return () => {
      removeEventListener("keydown", keys);
    };
  }, [route, mobile, collapsed]);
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
    document.title = chat ? (panel || chat.title) + " · 梭" : "梭";
  }, [panel, chat?.title]);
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
    inlineApprovals: data.approvals.filter((row) => row.chat === chat.id),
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
      data-view={panel || "聊天"}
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
                正在打开{panel}…
              </div>
            }
          >
            <Panel
              {...workspace}
              chat={
                chat.id === "new" &&
                !(panel === "设置" && workspace.section === "assistants")
                  ? data.chats.find((c) => c.id === "main")!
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
