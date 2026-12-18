import { confirmChoice } from "./components/Decision";
import { useEffect, useState, useRef } from "react";
import type { Draft } from "./treeDraft";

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
const address = () => new URLSearchParams(location.search);
const page = (route: URLSearchParams) =>
  [...views].find(([, value]) => value === route.get("view"))?.[0] || "";
export type TreeEdit = { draft: Draft; path?: number[] };
type Entry = {
  index: number;
  depth: number;
  chatBelow?: boolean;
  parent?: string;
  editor?: TreeEdit;
};
const readEntry = (): Entry => history.state ?? { index: 0, depth: 0 };
const url = (params: URLSearchParams) =>
  location.pathname + (params.size ? "?" + params : "");
function pageParams(
  route: URLSearchParams,
  name: string,
  section?: string,
  provider?: string,
) {
  const params = new URLSearchParams(route);
  const view = views.get(name);
  params.delete("item");
  params.delete("filter");
  if (view) params.set("view", view);
  else params.delete("view");
  if (section) params.set("section", section);
  else params.delete("section");
  if (provider) params.set("provider", provider);
  else params.delete("provider");
  return params;
}
export function useNavigation(reset: () => void) {
  const [{ route, entry }, setPage] = useState(() => ({
    route: address(),
    entry: readEntry(),
  }));
  const unsaved = useRef(false);
  const replacement = useRef<URLSearchParams>(null);
  const index = useRef(entry.index);
  const panel = page(route);
  const service =
    panel === "设置" &&
    route.get("section") === "models" &&
    route.has("provider");
  const editing = panel === "行为树" ? entry.editor : undefined;
  const backLabel = editing
    ? "返回全树"
    : service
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
    const entry = readEntry();
    index.current = entry.index;
    setPage({ entry, route: address() });
    reset();
  }
  function replace(params: URLSearchParams) {
    history.replaceState(readEntry(), "", url(params));
    sync();
  }
  async function push(
    params: URLSearchParams,
    child = false,
    editor?: TreeEdit,
  ) {
    if (unsaved.current && !(await allowDeparture())) return;
    const depth = child && panel ? entry.depth + 1 : 0;
    const chatBelow = child && (!panel || entry.chatBelow);
    history.pushState(
      {
        index: entry.index + 1,
        depth,
        chatBelow,
        parent: child ? panel : undefined,
        editor,
      },
      "",
      url(params),
    );
    sync();
  }
  async function back() {
    if (entry.parent !== undefined) {
      history.back();
      return;
    }
    if (unsaved.current && !(await allowDeparture())) return;
    replace(
      pageParams(route, service ? "设置" : "", service ? "models" : undefined),
    );
  }
  async function show(name: string, section?: string, provider?: string) {
    if (service && section === "models" && !provider) {
      back();
      return;
    }
    const params = pageParams(route, name, section, provider);
    if (params.toString() === route.toString() && !editing) {
      reset();
      return;
    }
    if (!panel || provider) return push(params, true);
    if (unsaved.current && !(await allowDeparture())) return;
    // A top-level page switch replaces the previous page, including its
    // nested details. Browser Back and the header then share one parent.
    const levels = name ? entry.depth : entry.depth + (entry.chatBelow ? 1 : 0);
    if (levels) {
      replacement.current = params;
      history.go(-levels);
    } else replace(params);
  }
  function openChild(name: string, item?: string) {
    const params = pageParams(route, name);
    if (item) params.set("item", item);
    return push(params, true);
  }
  function selectFilter(filter: string) {
    const params = new URLSearchParams(route);
    if (filter === "active") params.delete("filter");
    else params.set("filter", filter);
    replace(params);
  }
  function editTree(editor: TreeEdit) {
    return push(new URLSearchParams(route), true, editor);
  }
  function go(chat: string, message = "") {
    const params = new URLSearchParams({ chat });
    if (message) params.set("message", message);
    if (params.toString() === route.toString()) {
      reset();
      return;
    }
    return push(params);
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
      if (replacement.current) {
        const params = replacement.current;
        replacement.current = null;
        replace(params);
      } else sync();
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (unsaved.current) event.preventDefault();
    };
    addEventListener("beforeunload", unload);
    addEventListener("popstate", pop);
    return () => {
      removeEventListener("popstate", pop);
      removeEventListener("beforeunload", unload);
    };
  }, []);
  return {
    route,
    panel,
    show,
    go,
    back,
    backLabel,
    openChild,
    item: route.get("item"),
    filter: route.get("filter") || "active",
    selectFilter,
    editTree,
    editing,
    unsaved,
  };
}
