import { destinations } from "./destinations.ts";

export interface ParsedRoute {
  chatId: string | null;
  view: string;
  section: string;
  provider: string;
  item: string | null;
  filter: string;
  message: string;
}

export interface RouteTarget {
  chatId?: string;
  view?: string;
  section?: string;
  provider?: string;
  item?: string | null;
  filter?: string;
  message?: string;
}

const viewIds = new Set<string>(destinations.map((item) => item.id));

export function viewIdForTitle(title: string) {
  return destinations.find((item) => item.title === title)?.id || "";
}

export function viewTitleForId(id: string) {
  return destinations.find((item) => item.id === id)?.title || "";
}

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseLocation(pathname: string, search: string): ParsedRoute {
  const segments = pathname
    .split("/")
    .filter(Boolean)
    .map(decodeSegment);
  const params = new URLSearchParams(search);
  const item = params.get("item");
  const filter = params.get("filter") || "active";
  const message = params.get("message") || "";

  if (!segments.length) {
    return {
      chatId: "main",
      view: "",
      section: "general",
      provider: "",
      item,
      filter,
      message,
    };
  }

  if (segments[0] === "chats" && segments[1]) {
    return {
      chatId: segments[1],
      view: "",
      section: "general",
      provider: "",
      item,
      filter,
      message,
    };
  }

  if (segments[0] === "settings") {
    const section = segments[1] || "general";
    const provider = section === "models" && segments[2] ? segments[2] : "";
    return {
      chatId: null,
      view: "settings",
      section,
      provider,
      item,
      filter,
      message: "",
    };
  }

  if (viewIds.has(segments[0])) {
    return {
      chatId: null,
      view: segments[0],
      section: "general",
      provider: "",
      item,
      filter,
      message: "",
    };
  }

  return {
    chatId: "main",
    view: "",
    section: "general",
    provider: "",
    item,
    filter,
    message,
  };
}

export function buildUrl(target: RouteTarget): string {
  const params = new URLSearchParams();
  let pathname = "/";

  if (target.view) {
    if (target.view === "settings") {
      if (target.section === "models" && target.provider) {
        pathname = `/settings/models/${encodeURIComponent(target.provider)}`;
      } else if (target.section && target.section !== "general") {
        pathname = `/settings/${encodeURIComponent(target.section)}`;
      } else {
        pathname = "/settings";
      }
    } else {
      pathname = `/${encodeURIComponent(target.view)}`;
    }
    if (target.item) params.set("item", target.item);
    if (target.filter && target.filter !== "active")
      params.set("filter", target.filter);
  } else {
    const chatId = target.chatId || "main";
    pathname =
      chatId === "main" ? "/" : `/chats/${encodeURIComponent(chatId)}`;
    if (target.message) params.set("message", target.message);
  }

  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function isDraftLocation(pathname = location.pathname) {
  return parseLocation(pathname, "").chatId === "new";
}
