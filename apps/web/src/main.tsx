import { useEvents } from "./useEvents";
import { Sheet, SheetContent, SheetTitle } from "./components/ui/sheet";
import { Separator } from "./components/ui/separator";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { lazy, Suspense, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  CalendarDays,
  ChevronRight,
  ChevronDown,
  Ellipsis,
  Inbox,
  PanelRight,
  Plus,
  Search,
  SquarePen,
  Workflow,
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

export interface Workspace {
  data: Snapshot;
  inlineApprovals: Item[];
  chat: Item;
  panel: string;
  section: string;
  provider: string;
  show: (page: string, section?: string, provider?: string) => void;
  go: (id: string, message?: string) => void;
  edit: (changes: any, row?: Item) => Promise<void>;
  create: (opts?: any) => Promise<void>;
  target: string;
}
const address = () => new URLSearchParams(location.search);
function focusSheet(event: Event) {
  event.preventDefault();
  if (event.target instanceof HTMLElement) event.target.focus();
}
const views = new Map([
  ["任务", "tasks"],
  ["日程", "calendar"],
  ["收件箱", "inbox"],
  ["自动化", "automation"],
  ["行为树", "tree"],
  ["项目", "projects"],
  ["记忆", "memory"],
  ["设置", "settings"],
  ["搜索", "search"],
  ["文件", "files"],
  ["话题", "topics"],
  ["已归档", "archive"],
  ["高级配置", "advanced"],
]);
function App() {
  const { data, error, refetch } = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api<Snapshot>("bootstrap"),
    refetchInterval: 35000,
  });
  const [route, setRoute] = useState(address),
    [compact, setCompact] = useState(
      () => matchMedia("(max-width: 1180px)").matches,
    ),
    [info, details] = useState(false),
    [mobile, drawer] = useState(false),
    [side, setSide] = useState<string | undefined>(localStorage.side),
    [online, connect] = useState(false);
  const collapsed = side ? side === "closed" : compact;
  const panel =
    [...views].find(([, view]) => view === route.get("view"))?.[0] || "";
  const chat = route.has("chat")
    ? data?.chats.find((row) => row.id === route.get("chat"))
    : data?.chats[0];
  function navigate(params: URLSearchParams) {
    if (params.toString() !== route.toString())
      history.pushState(
        params.has("provider") &&
          !route.has("provider") &&
          route.get("section") === "models"
          ? { fromModels: true }
          : null,
        "",
        location.pathname + (params.size ? "?" + params : ""),
      );
    setRoute(params);
    drawer(false);
    details(false);
  }
  function show(name: string, section?: string, provider?: string) {
    if (
      name === "设置" &&
      section === "models" &&
      !provider &&
      route.has("provider") &&
      history.state?.fromModels
    ) {
      history.back();
      return;
    }
    const params = new URLSearchParams(route);
    if (name === "设置" && section) params.set("section", section);
    else params.delete("section");
    if (name === "设置" && section === "models" && provider)
      params.set("provider", provider);
    else params.delete("provider");
    const view = views.get(name);
    if (view) params.set("view", view);
    else params.delete("view");
    navigate(params);
  }
  function go(id: string, message = "") {
    const params = new URLSearchParams({ chat: id });
    if (message) params.set("message", message);
    navigate(params);
  }
  async function create(opts: any = {}) {
    const row = await api("conversations", opts);
    await refetch();
    go(row.id);
  }
  async function edit(changes: any, row = chat) {
    if (!row) return;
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
    const pop = () => {
      setRoute(address());
      drawer(false);
      details(false);
    };
    const keys = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        document.querySelector(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        )
      )
        return;
      if (event.key === "Escape") {
        drawer(false);
        if (!panel) details(false);
        if (panel === "设置" && !mobile) {
          if (route.has("provider")) show("设置", "models");
          else show("");
        }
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
    addEventListener("popstate", pop);
    return () => {
      removeEventListener("keydown", keys);
      removeEventListener("popstate", pop);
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
        <img src="/mark.svg" width={46} />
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
    data,
    inlineApprovals: data.approvals.filter(
      (row) => row.chat === chat.id && row.status === "pending",
    ),
    chat,
    panel,
    show,
    go,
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
  const { sidebar, pageMenu, menu, recent, activeTasks, unread, approvals } =
    navigation(workspace, toggle, drawer);
  const otherApprovals = approvals - workspace.inlineApprovals.length;
  return (
    <div className={`shell ${collapsed ? "closed" : ""}`}>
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
              <img src="/mark.svg" width={23} alt="" />梭<ChevronRight />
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
            ) : (
              <Dropdown items={menu(chat)} align="start">
                <Button variant="ghost" className="chat-title">
                  <span className="truncate">{chat.title}</span>
                  <ChevronDown />
                </Button>
              </Dropdown>
            )}
            {!panel &&
              recent.map((item) => (
                <Button
                  variant="plain"
                  size="plain"
                  className="recent truncate"
                  key={item.id}
                  onClick={() => go(item.id)}
                >
                  {item.title}
                </Button>
              ))}
          </div>
          {panel && (
            <Button
              variant="plain"
              size="plain"
              className="island back-chat"
              onClick={() => show("")}
              title={chat.title}
            >
              <ArrowLeft />
              返回聊天
            </Button>
          )}
          <Button
            variant="plain"
            size="plain"
            className="island task-count"
            aria-label="任务"
            title={`${activeTasks.length} 项任务进行中`}
            onClick={() => show("任务")}
          >
            <i className={activeTasks.length ? "active" : ""} />
            <span>任务</span>
            {activeTasks.length}
          </Button>
          <div className="island tools-bar">
            <IconButton
              label="日程"
              aria-pressed={panel === "日程"}
              onClick={() => show("日程")}
            >
              <CalendarDays />
            </IconButton>
            <IconButton label="新建聊天" onClick={() => create()}>
              <Plus />
            </IconButton>
            <IconButton
              label="收件箱"
              aria-pressed={panel === "收件箱"}
              className="relative"
              onClick={() => show("收件箱")}
            >
              <Inbox />
              {!!(unread || approvals) && <i />}
            </IconButton>
            <Separator className="sep" orientation="vertical" />
            <IconButton
              label="自动化"
              aria-pressed={panel === "自动化"}
              onClick={() => show("自动化")}
            >
              <Workflow />
            </IconButton>
            <IconButton
              label="搜索"
              aria-pressed={panel === "搜索"}
              onClick={() => show("搜索")}
            >
              <Search />
            </IconButton>
            {!panel && (
              <IconButton
                label="聊天详情"
                aria-pressed={info}
                onClick={() => details(!info)}
              >
                <PanelRight />
              </IconButton>
            )}
            <Dropdown
              items={[
                {
                  label: "新建聊天",
                  icon: <SquarePen />,
                  onClick: () => create(),
                },
                ...pageMenu,
                ...(panel
                  ? []
                  : [
                      {
                        label: "聊天详情",
                        icon: <PanelRight />,
                        onClick: () => details(!info),
                      },
                    ]),
              ]}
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
            <Panel {...workspace} key={chat.id + ":" + panel} />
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
