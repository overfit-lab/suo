import { QueryClient } from "@tanstack/react-query";
import { assistantName } from "../../../../packages/contracts/profile.ts";
import { toast } from "sonner";
import type {
  AutomationSnapshot,
  CalendarSnapshot,
  Item,
  LibrarySnapshot,
  MemoryItem,
  Message,
  ShellSnapshot,
  Snapshot,
  WebSettingsSnapshot,
  WorkSnapshot,
} from "../../../../packages/contracts/index.ts";

export type {
  AutomationSnapshot,
  CalendarSnapshot,
  Item,
  LibrarySnapshot,
  MemoryItem,
  Message,
  ShellSnapshot,
  Snapshot,
  WebSettingsSnapshot,
  WorkSnapshot,
};

export const query = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false },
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

export async function api<T>(
  path: string,
  body?: unknown,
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
  let data: unknown = undefined;
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      data = await res.json();
    } catch {
      data = undefined;
    }
  } else {
    const raw = await res.text().catch(() => "");
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = { message: raw.slice(0, 240) };
      }
    }
  }
  if (!res.ok) {
    const error = (data && typeof data === "object" ? data : {}) as {
      message?: unknown;
      code?: unknown;
      retryable?: unknown;
    };
    const reason =
      typeof error.message === "string" && error.message
        ? error.message
        : `请求失败 (HTTP ${res.status})`;
    if (method !== "GET") flash(reason);
    throw new ApiError(reason, {
      status: res.status,
      code: typeof error.code === "string" ? error.code : "",
      retryable:
        typeof error.retryable === "boolean" ? error.retryable : undefined,
    });
  }
  return data as T;
}

export const ended = (row: Item) =>
  ["completed", "done", "cancelled"].includes(row.status);

export function assistantSetup(data: ShellSnapshot) {
  return data.backends.length || data.keys.length
    ? { section: "assistants", title: "选择助手" }
    : { section: "models", title: "配置模型服务" };
}

export async function refresh(
  keys: readonly (readonly unknown[])[],
): Promise<void> {
  if (!keys.length) return;
  await Promise.all(
    keys.map((queryKey) => query.invalidateQueries({ queryKey })),
  );
}

export function action<T = unknown>(
  conversationId: string,
  op: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  return api<T>("actions", { op, conversationId, args });
}

export const download = (id: string) => `/api/v1/artifacts/${id}/versions/1`;
export const botDisplayName = (prefs?: Record<string, string>) =>
  prefs?.persona?.trim() || assistantName;
export const chatDisplayTitle = (
  row: { id: string; title?: string },
  prefs?: Record<string, string>,
) => (row.id === "main" ? botDisplayName(prefs) : row.title || "未命名聊天");
export const timestamp = (time: number, zone?: string) =>
  new Date(time).toLocaleString("zh-CN", {
    timeZone: zone,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
