import { startTransition, useEffect, useRef, useState } from "react";
import { confirmChoice } from "../components/Decision";
import { viewTitle, type ViewId } from "../api/destinations";
import { buildUrl, parseLocation, type ParsedRoute } from "../api/routes";
import { getLastChat, setLastChat } from "../api/storage";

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

function readLocation(): ParsedRoute {
  const parsed = parseLocation(location.pathname, location.search);
  if (parsed.chatId) setLastChat(parsed.chatId);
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
  const panel = route.view;
  const title = viewTitle(panel);
  const chatId = route.chatId ?? getLastChat();
  const service =
    panel === "settings" && route.section === "models" && !!route.provider;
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

  async function show(view: ViewId, section?: string, provider?: string) {
    if (service && section === "models" && !provider) {
      await back();
      return;
    }
    const nextUrl = buildUrl({ view, section, provider });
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
      returnTo: entry.returnTo,
    });
  }

  function openChild(view: ViewId, item?: string) {
    const nextUrl = buildUrl({ view, item });
    return push(nextUrl, {
      parent: title || undefined,
      returnTo: panel ? entry.returnTo : currentUrl(),
    });
  }

  function go(targetChat: string, message = "") {
    setLastChat(targetChat);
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
        parent: title || undefined,
        returnTo: panel ? entry.returnTo : currentUrl(),
        initialSearch: term,
      }),
    view: route.view,
    panel,
    title,
    show,
    go,
    back,
    backLabel,
    openChild,
    openProjects: (item?: string) =>
      push(buildUrl({ view: "settings", section: "projects", item }), {
        parent: title || undefined,
        returnTo: panel ? entry.returnTo : currentUrl(),
      }),
    finishDraft: (id: string) => {
      setLastChat(id);
      replace(buildUrl({ chatId: id }), { index: index.current });
    },
    item: route.item,
    unsaved,
  };
}
