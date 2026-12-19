import { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  Snapshot,
  Item,
  Message,
} from "../../../packages/contracts/index.ts";
export type { Snapshot, Item, Message };
export const query = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 8000, refetchOnWindowFocus: true },
  },
});
export function flash(text: string) {
  toast(text, { id: text });
}
export class ApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  constructor(
    message: string,
    options: { status: number; code?: string; retryable?: boolean },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code ?? "";
    this.retryable =
      options.retryable ?? (options.status === 0 || options.status >= 500);
  }
}
export async function api<T = any>(
  path: string,
  body?: any,
  method = body ? "POST" : "GET",
): Promise<T> {
  const form = body instanceof FormData;
  let res: Response;
  try {
    res = await fetch("/api/v1/" + path, {
      method,
      headers: {
        "X-Suo": "1",
        ...(body && !form ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? (form ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    const reason = "连接中断，请检查本机服务。草稿仍会保留。";
    if (method !== "GET") flash(reason);
    throw new ApiError(reason, { status: 0, code: "NETWORK" });
  }
  const data = await res.json();
  if (!res.ok) {
    const reason = data.message || "请求失败";
    if (method !== "GET") flash(reason);
    throw new ApiError(reason, {
      status: res.status,
      code: data.code,
      retryable: data.retryable,
    });
  }
  return data;
}
export function ruleScope(data: Snapshot, rule: Item) {
  const { conversationId, workspaceId: workspace } = rule.spec.scope;
  return (
    [
      workspace
        ? data.projects.find((project) => project.id === workspace)?.title ||
          "指定项目"
        : null,
      conversationId
        ? data.chats.find((chat) => chat.id === conversationId)?.title ||
          "指定聊天"
        : null,
    ]
      .filter(Boolean)
      .join(" · ") || "所有聊天"
  );
}
export const ended = (row: Item) =>
  ["completed", "done", "cancelled"].includes(row.status);
export function assistantSetup(data: Snapshot) {
  return data.backends.length || data.keys.length
    ? { section: "assistants", title: "选择助手" }
    : { section: "models", title: "配置模型服务" };
}
export function refresh() {
  void query.invalidateQueries({ queryKey: ["taskActivity"] });
  void query.invalidateQueries({ queryKey: ["snapshot"] });
  void query.invalidateQueries({ queryKey: ["messages"] });
  void query.invalidateQueries({ queryKey: ["inbox"] });
}
export function action(
  chat: string,
  op: string,
  args: Record<string, any> = {},
) {
  return api("actions", { op, chat, args }).then((row) => {
    refresh();
    return row;
  });
}
export const download = (id: string) => `/api/v1/artifacts/${id}/versions/1`;
export const timestamp = (time: number, zone?: string) =>
  new Date(time).toLocaleString("zh-CN", {
    timeZone: zone,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export const status = (s: string) => s;
