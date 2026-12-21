import { startTransition, useEffect, useRef, useState } from "react";
import { confirmChoice } from "./components/Decision";
import {
  buildUrl,
  parseLocation,
  viewIdForTitle,
  viewTitleForId,
  type ParsedRoute,
} from "./routes";

const LAST_CHAT_KEY = "suo:lastChat";

type Entry = {
  index: number;
  parent?: string;
  returnTo?: string;
  initialSearch?: string;
};

function readEntry(): Entry {
  return history.state && typeof history.state.index === "number"
    ? (history.state as Entry)
    : { index: 0 };
}

function readLastChat() {
  try {
    return sessionStorage.getItem(LAST_CHAT_KEY) || "main";
  } catch {
    return "main";
  }
}

function saveLastChat(chatId: string) {
  if (!chatId || chatId === "new") return;
  try {
    sessionStorage.setItem(LAST_CHAT_KEY, chatId);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function readLocation(): ParsedRoute {
  const parsed = parseLocation(location.pathname, location.search);
  if (parsed.chatId) saveLastChat(parsed.chatId);
  return parsed;
}

function currentUrl() {
  return location.pathname + location.search;
}

export function useNavigation(reset: () => void) {
  const [{ route, entry }, setPage] = useState(() => ({
    route: readLocation(),
    entry: readEntry(),
  }));
  const unsaved = useRef(false);
  const index = useRef(entry.index);
  const panel = viewTitleForId(route.view);
  const chatId = route.chatId ?? readLastChat();
  const service =
    panel === "设置" && route.section === "models" && !!route.provider;
  const backLabel = service
    ? "返回模型服务"
    : "返回" + (entry.parent || "聊天");

  async function allowDeparture() {
    if (!unsaved.current) return true;
    if (!(await confirmChoice("放弃尚未保存的修改？", { accept: "放弃修改" })))
      return false;
    unsaved.current = false;
    return true;
  }

  function sync() {
    const nextEntry = readEntry();
    const nextRoute = readLocation();
    index.current = nextEntry.index;
    startTransition(() => {
      setPage({ entry: nextEntry, route: nextRoute });
      reset();
    });
  }

  function replace(nextUrl: string, nextEntry: Entry = readEntry()) {
    history.replaceState(nextEntry, "", nextUrl);
    sync();
  }

  async function push(
    nextUrl: string,
    opts: { parent?: string; returnTo?: string; initialSearch?: string } = {},
  ) {
    if (unsaved.current && !(await allowDeparture())) return;
    const nextEntry: Entry = {
      index: index.current + 1,
      parent: opts.parent,
      returnTo: opts.returnTo,
      initialSearch: opts.initialSearch,
    };
    history.pushState(nextEntry, "", nextUrl);
    sync();
  }

  async function back() {
    if (entry.parent) {
      history.back();
      return;
    }
    if (unsaved.current && !(await allowDeparture())) return;
    if (service) {
      replace(buildUrl({ view: "settings", section: "models" }), {
        ...entry,
        parent: undefined,
      });
      return;
    }
    const target = entry.returnTo || buildUrl({ chatId });
    replace(target, { index: index.current });
  }

  async function show(name: string, section?: string, provider?: string) {
    if (service && section === "models" && !provider) {
      await back();
      return;
    }
    const view = viewIdForTitle(name);
    const nextUrl = view
      ? buildUrl({ view, section, provider })
      : buildUrl({ chatId });
    if (nextUrl === currentUrl()) {
      reset();
      return;
    }
    if (!panel) {
      return push(nextUrl, { returnTo: currentUrl() });
    }
    if (provider) {
      return push(nextUrl, { parent: "模型服务", returnTo: entry.returnTo });
    }
    if (unsaved.current && !(await allowDeparture())) return;
    replace(nextUrl, {
      index: index.current,
      returnTo: view ? entry.returnTo : undefined,
    });
  }

  function openChild(name: string, item?: string) {
    const view = viewIdForTitle(name);
    const nextUrl = buildUrl({ view, item });
    return push(nextUrl, {
      parent: panel || undefined,
      returnTo: panel ? entry.returnTo : currentUrl(),
    });
  }

  function selectFilter(filter: string) {
    const nextUrl = buildUrl({
      view: route.view,
      section: route.section,
      provider: route.provider,
      item: route.item,
      filter,
    });
    replace(nextUrl);
  }

  function go(targetChat: string, message = "") {
    saveLastChat(targetChat);
    const nextUrl = buildUrl({ chatId: targetChat, message });
    if (nextUrl === currentUrl()) {
      reset();
      return;
    }
    return push(nextUrl);
  }

  useEffect(() => {
    let restoring = false;
    const pop = async () => {
      if (restoring) {
        restoring = false;
        return;
      }
      if (unsaved.current && !(await allowDeparture())) {
        const offset = index.current - readEntry().index;
        if (offset) {
          restoring = true;
          history.go(offset);
        }
        return;
      }
      sync();
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (unsaved.current) event.preventDefault();
    };
    addEventListener("beforeunload", unload);
    addEventListener("popstate", pop);
    return () => {
      removeEventListener("beforeunload", unload);
      removeEventListener("popstate", pop);
    };
  }, []);

  return {
    route,
    chatId,
    initialSearch: entry.initialSearch ?? "",
    searchHistory: (term: string) =>
      push(buildUrl({ view: "search" }), {
        parent: panel || undefined,
        returnTo: panel ? entry.returnTo : currentUrl(),
        initialSearch: term,
      }),
    panel,
    show,
    go,
    back,
    backLabel,
    openChild,
    openProjects: (item?: string) =>
      push(buildUrl({ view: "settings", section: "projects", item }), {
        parent: panel || undefined,
        returnTo: panel ? entry.returnTo : currentUrl(),
      }),
    finishDraft: (id: string) => {
      saveLastChat(id);
      replace(buildUrl({ chatId: id }), { index: index.current });
    },
    item: route.item,
    filter: route.filter,
    selectFilter,
    unsaved,
  };
}
