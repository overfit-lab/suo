import { useState } from "react";
import {
  Cable,
  ChevronDown,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import {
  action,
  api,
  ApiError,
  flash,
  refresh,
  timestamp,
  type Item,
} from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { useAutomation } from "../api/queries";
import { McpFormDialog, type McpEditTarget } from "./McpFormDialog";
import { confirmChoice } from "../components/Decision";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";

export function McpSettings({ chat }: { chat: Item }) {
  const automation = useAutomation();
  const rows = automation.data?.connectors ?? [];
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpEditTarget | null>(null);

  async function startOAuth(row: Item) {
    setBusyId(row.id);
    try {
      const { authUrl } = await api<{ authUrl: string }>(
        `connectors/${row.id}/oauth/start`,
        {},
      );
      window.open(authUrl, "_blank", "noopener");
      flash("已打开授权页面，完成授权后返回点击「测试连接」");
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    } finally {
      setBusyId(null);
    }
  }

  async function handleTest(row: Item) {
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.test", { id: row.id });
      void refresh(keysForDomains("automation"));
      flash("连接成功，已刷新工具列表");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        if (
          row.transport === "streamable-http" &&
          (await confirmChoice(
            "此 MCP 服务需要先完成 OAuth 授权登录，是否立即前往授权？",
            {
              title: `授权「${row.title}」`,
              accept: "前往授权登录",
            },
          ))
        ) {
          await startOAuth(row);
        }
        return;
      }
      if (!(error instanceof ApiError)) throw error;
    } finally {
      setBusyId(null);
    }
  }

  async function handleEdit(row: Item) {
    setBusyId(row.id);
    try {
      const info = await api<Item>("connectors/" + row.id);
      setEditing({
        id: info.id,
        title: info.title,
        config: info.config,
      });
      setDialogOpen(true);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(row: Item) {
    if (
      !(await confirmChoice(
        "删除后将断开连接并清除此连接的请求头、环境变量与 OAuth 令牌。",
        {
          title: `删除连接「${row.title}」？`,
          detail: row.target,
          accept: "删除连接",
          destructive: true,
        },
      ))
    )
      return;
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.delete", { id: row.id });
      void refresh(keysForDomains("automation"));
      flash("已删除连接");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDisable(row: Item) {
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.disable", { id: row.id });
      void refresh(keysForDomains("automation"));
      flash("已停用连接");
    } finally {
      setBusyId(null);
    }
  }

  async function handleOAuthLogout(row: Item) {
    if (
      !(await confirmChoice("退出后将清除已保存的 OAuth 访问令牌。", {
        title: `退出「${row.title}」的 OAuth 授权？`,
        accept: "退出授权",
        destructive: true,
      }))
    )
      return;
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.oauth_logout", { id: row.id });
      void refresh(keysForDomains("automation"));
      flash("已清除 OAuth 授权");
    } finally {
      setBusyId(null);
    }
  }

  async function updateAllowed(row: Item, allowed: string[]) {
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.authorize", { id: row.id, allowed });
      void refresh(keysForDomains("automation"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div data-suo-slot="mcp-settings">
      <div className="settings-heading">
        <h2>应用连接 (MCP)</h2>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setEditing(null);
            setDialogOpen(true);
          }}
        >
          <Plus />
          添加连接
        </Button>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        连接外部 MCP 服务（HTTP 或本地命令），测试发现工具后勾选允许助手使用的能力。
      </p>

      {!rows.length ? (
        <Empty className="mt-7 border border-solid">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Cable />
            </EmptyMedia>
            <EmptyTitle>还没有连接应用</EmptyTitle>
            <EmptyDescription>
              添加 HTTP 或本地命令 MCP 服务后，可在此完成 OAuth 授权、发现工具并选择放行的功能。
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid gap-3">
          {rows.map((row) => {
            const busy = busyId === row.id;
            const isHttp = row.transport === "streamable-http";
            const oauthConnected = !!row.oauth?.connected;
            const tools = (row.tools ?? []) as Array<{
              name: string;
              description?: string;
            }>;
            const allowed = (row.allowed ?? []) as string[];
            return (
              <section
                key={row.id}
                className="rounded-lg border p-3.5 grid gap-2"
              >
                <div className="row">
                  <strong>
                    {row.title}{" "}
                    <small className="font-normal text-muted-foreground">
                      · {isHttp ? "HTTP" : "Stdio"}
                    </small>
                  </strong>
                  <small>
                    {oauthConnected ? "OAuth 已授权 · " : ""}
                    {row.enabled
                      ? `已启用（${allowed.length}/${tools.length} 工具）`
                      : "未启用"}
                  </small>
                </div>
                {row.target && (
                  <small className="font-mono text-xs break-all text-muted-foreground">
                    {row.target}
                  </small>
                )}
                <small className="text-muted-foreground">
                  更新于 {timestamp(row.updated)}
                  {row.headerKeys?.length
                    ? ` · 请求头：${row.headerKeys.join("、")}`
                    : ""}
                  {row.envKeys?.length
                    ? ` · 环境变量：${row.envKeys.join("、")}`
                    : ""}
                </small>

                <fieldset disabled={busy} className="actions">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleTest(row)}
                  >
                    <RefreshCw className="size-3.5" />
                    测试连接
                  </Button>
                  {isHttp && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        oauthConnected
                          ? handleOAuthLogout(row)
                          : startOAuth(row)
                      }
                    >
                      <KeyRound className="size-3.5" />
                      {oauthConnected ? "退出 OAuth" : "OAuth 授权"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleEdit(row)}
                  >
                    <Pencil className="size-3.5" />
                    编辑
                  </Button>
                  {row.enabled && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDisable(row)}
                    >
                      停用
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleDelete(row)}
                  >
                    <Trash2 className="size-3.5" />
                    删除
                  </Button>
                </fieldset>

                {tools.length > 0 && (
                  <McpToolList
                    tools={tools}
                    allowed={allowed}
                    busy={busy}
                    onChange={(next) => updateAllowed(row, next)}
                  />
                )}
              </section>
            );
          })}
        </div>
      )}

      {dialogOpen && (
        <McpFormDialog
          key={editing?.id ?? "new"}
          chat={chat}
          open={dialogOpen}
          editing={editing}
          onClose={() => {
            setDialogOpen(false);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function McpToolList({
  tools,
  allowed,
  busy,
  onChange,
}: {
  tools: Array<{ name: string; description?: string }>;
  allowed: string[];
  busy: boolean;
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const allowedSet = new Set(allowed);
  const keyword = query.trim().toLowerCase();
  const visible = keyword
    ? tools.filter(
        (t) =>
          t.name.toLowerCase().includes(keyword) ||
          (t.description ?? "").toLowerCase().includes(keyword),
      )
    : tools;
  const visibleNames = visible.map((t) => t.name);
  const allVisibleEnabled =
    visible.length > 0 && visibleNames.every((name) => allowedSet.has(name));
  const anyVisibleEnabled = visibleNames.some((name) => allowedSet.has(name));

  function enableVisible() {
    onChange([...new Set([...allowed, ...visibleNames])]);
  }

  function disableVisible() {
    const drop = new Set(visibleNames);
    onChange(allowed.filter((name) => !drop.has(name)));
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="w-full pt-1">
      <CollapsibleTrigger className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-muted/60">
        <span className="flex items-center gap-2">
          <span>工具授权</span>
          <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
            {allowed.length}/{tools.length}
          </span>
        </span>
        <ChevronDown
          className={`size-3.5 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-2 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {tools.length >= 6 ? (
            <div className="relative min-w-40 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={query}
                onValueChange={setQuery}
                placeholder="筛选工具名称或说明"
                aria-label="筛选工具"
                className="h-8 pl-8 text-xs"
              />
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              勾选允许助手调用的工具
            </span>
          )}
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || visible.length === 0 || allVisibleEnabled}
              onClick={enableVisible}
            >
              {keyword ? "启用筛选" : "全部启用"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !anyVisibleEnabled}
              onClick={disableVisible}
            >
              {keyword ? "取消筛选" : "全部取消"}
            </Button>
          </div>
        </div>
        <div
          data-suo-slot="mcp-tool-list"
          className="max-h-80 overflow-y-auto rounded-md border divide-y divide-border/60"
        >
          {visible.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              没有匹配「{query.trim()}」的工具
            </div>
          ) : (
            visible.map((tool) => {
              const checked = allowedSet.has(tool.name);
              return (
                <label
                  key={tool.name}
                  className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <Checkbox
                    className="mt-0.5 shrink-0"
                    disabled={busy}
                    checked={checked}
                    onCheckedChange={(next) =>
                      onChange(
                        next === true
                          ? [...new Set([...allowed, tool.name])]
                          : allowed.filter((n) => n !== tool.name),
                      )
                    }
                  />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span
                      className={`font-mono text-xs font-semibold break-all ${
                        checked ? "text-foreground" : "text-foreground/70"
                      }`}
                    >
                      {tool.name}
                    </span>
                    {tool.description && (
                      <span
                        title={tool.description}
                        className="line-clamp-2 text-xs leading-relaxed text-muted-foreground"
                      >
                        {tool.description}
                      </span>
                    )}
                  </span>
                </label>
              );
            })
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
