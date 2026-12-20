import { ProjectPicker } from "./ProjectPicker";
import { canChooseProject } from "../../../packages/contracts/project";
import { useChatDraft } from "./useChatDraft";
import { useNavigation } from "./useNavigation";
import { useEvents } from "./useEvents";
import { Sheet, SheetContent, SheetTitle } from "./components/ui/sheet";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { lazy, Suspense, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  PanelLeftOpen,
  ChevronDown,
  Ellipsis,
  PanelRight,
  SquarePen,
} from "lucide-react";
import { Dropdown, IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { api, query, flash, type Item, type Snapshot } from "./api";
import { Chat } from "./Chat";
import { DecisionHost } from "./components/Decision";
import "./styles.css";
import { navigation } from "./Navigation";

const Panel = lazy(async () => ({ default: (await import("./Panel")).Panel }));
const Details = lazy(async () => ({
  default: (await import("./Details")).Details,
}));

export interface Workspace extends Omit<
  ReturnType<typeof useNavigation>,
  "route"
> {
  draft: ReturnType<typeof useChatDraft>;
  data: Snapshot;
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
  const [compact, setCompact] = useState(
      () => matchMedia("(max-width: 1180px)").matches,
    ),
    [info, details] = useState(false),
    [mobile, drawer] = useState(false),
    [side, setSide] = useState<string | undefined>(localStorage.side),
    [online, connect] = useState(false);
  const collapsed = side ? side === "closed" : compact;
  const { route, ...nav } = useNavigation(() => {
    drawer(false);
    details(false);
  });
  const { panel, go, show, back, backLabel } = nav;
  const draft = useChatDraft(data, go, nav.finishDraft);
  const chat =
    route.get("chat") === "new"
      ? draft.chat
      : route.has("chat")
        ? data?.chats.find((row) => row.id === route.get("chat"))
        : data?.chats[0];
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
        else details(false);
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
      }
    };
    addEventListener("keydown", keys);
    return () => {
      removeEventListener("keydown", keys);
    };
  }, [route, mobile]);
  useEffect(() => {
    const compactView = matchMedia("(max-width: 1180px)");
    const phone = matchMedia("(max-width: 760px)");
    function updateLayout() {
      setCompact(compactView.matches);
      if (!phone.matches) drawer(false);
    }
    compactView.addEventListener("change", updateLayout);
    phone.addEventListener("change", updateLayout);
    return () => {
      compactView.removeEventListener("change", updateLayout);
      phone.removeEventListener("change", updateLayout);
    };
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      const theme = data?.preferences.theme;
      document.documentElement.dataset.theme =
        theme && theme !== "system" ? theme : media.matches ? "dark" : "light";
    };
    update();
    media.addEventListener("change", update);
    document.title = chat ? (panel || chat.title) + " · 梭" : "梭";
    return () => media.removeEventListener("change", update);
  }, [panel, chat?.title, data?.preferences.theme]);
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
    inlineApprovals: data.approvals.filter((row) => row.chat === chat.id),
    chat,
    ...nav,
    edit,
    create,
    section: route.get("section") || "general",
    provider: route.get("provider") || "",
    target: route.get("message") || "",
  };
  function toggle() {
    if (matchMedia("(max-width: 760px)").matches) drawer(!mobile);
    else {
      localStorage.side = collapsed ? "open" : "closed";
      setSide(localStorage.side);
    }
  }
  const { sidebar, pageMenu, menu } = navigation(workspace, toggle);
  const otherApprovals =
    data.approvals.length - workspace.inlineApprovals.length;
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
        <header className="topbar">
          <div className="island switcher">
            <Button
              variant="plain"
              size="plain"
              aria-label="展开侧栏"
              title="所有聊天"
              className="opener"
              onClick={toggle}
            >
              <PanelLeftOpen />
            </Button>
            {panel ? (
              <Dropdown items={pageMenu} align="start">
                <Button
                  variant="ghost"
                  className="chat-title"
                  aria-label="切换页面"
                >
                  {panel}
                  <ChevronDown />
                </Button>
              </Dropdown>
            ) : chat.id === "new" ? (
              <span className="chat-title">{chat.title}</span>
            ) : (
              <Dropdown items={menu(chat)} align="start">
                <Button
                  variant="ghost"
                  className="chat-title"
                  aria-label={`当前聊天选项 · ${chat.title}`}
                >
                  <span className="truncate">{chat.title}</span>
                  <ChevronDown />
                </Button>
              </Dropdown>
            )}
          </div>
          {!panel && chat.id !== "main" && !canChooseProject(chat) && (
            <ProjectPicker work={workspace} position="header" />
          )}
          {panel ? (
            <Button
              variant="ghost"
              size="sm"
              className="back-chat"
              onClick={back}
            >
              <ArrowLeft />
              {backLabel}
            </Button>
          ) : (
            <>
              <div className="island tools-bar">
                <IconButton
                  label="新建聊天"
                  className="quick-chat"
                  onClick={() => create()}
                >
                  <SquarePen />
                </IconButton>
                {chat.id !== "new" && (
                  <IconButton
                    className="details-trigger"
                    label="聊天详情"
                    aria-pressed={info}
                    onClick={() => details(!info)}
                  >
                    <PanelRight />
                  </IconButton>
                )}
                <Dropdown
                  items={
                    collapsed || compact
                      ? [
                          {
                            label: "新建聊天",
                            icon: <SquarePen />,
                            onClick: () => create(),
                          },
                          ...pageMenu,
                          ...(chat.id === "new"
                            ? []
                            : [
                                {
                                  label: "聊天详情",
                                  icon: <PanelRight />,
                                  onClick: () => details(!info),
                                },
                              ]),
                        ]
                      : pageMenu.filter((item) => item.group === "chat")
                  }
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="更多"
                    title="更多"
                  >
                    <Ellipsis />
                  </Button>
                </Dropdown>
              </div>
            </>
          )}
        </header>
        {!online && (
          <div role="status" className="pending">
            正在重新连接…
          </div>
        )}
        {!panel && otherApprovals > 0 && (
          <Button
            variant="plain"
            size="plain"
            className="pending"
            onClick={() => show("收件箱")}
          >
            有 {otherApprovals} 项操作等待你的批准，前往处理 →
          </Button>
        )}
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
              key={chat.id + ":" + panel}
            />
          </Suspense>
        )}
      </main>
      {info && (
        <Suspense fallback={null}>
          {compact ? (
            <Sheet open onOpenChange={details}>
              <SheetContent
                aria-describedby={undefined}
                className="details-sheet"
                onOpenAutoFocus={focusSheet}
                showCloseButton={false}
              >
                <SheetTitle className="sr-only">聊天详情</SheetTitle>
                <Details {...workspace} close={() => details(false)} />
              </SheetContent>
            </Sheet>
          ) : (
            <Details {...workspace} close={() => details(false)} />
          )}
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
      <TooltipProvider delayDuration={500}>
        <App />
      </TooltipProvider>
      <DecisionHost />
      <Toaster duration={3000} />
    </QueryClientProvider>,
  );
}
mount();
