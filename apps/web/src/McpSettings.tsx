import { useState } from "react";
import { Cable, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
  action,
  api,
  ApiError,
  flash,
  refresh,
  timestamp,
  type Item,
  type Snapshot,
} from "./api";
import { McpFormDialog, type McpEditTarget } from "./McpFormDialog";
import { confirmChoice } from "./components/Decision";
import { Button } from "./components/ui/button";
import { Checkbox } from "./components/ui/checkbox";
import { Label } from "./components/ui/label";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./components/ui/empty";

export function McpSettings({
  data,
  chat,
}: {
  data: Snapshot;
  chat: Item;
}) {
  const rows = data.connectors ?? [];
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
      refresh();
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
      refresh();
      flash("已删除连接");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDisable(row: Item) {
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.disable", { id: row.id });
      refresh();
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
      refresh();
      flash("已清除 OAuth 授权");
    } finally {
      setBusyId(null);
    }
  }

  async function updateAllowed(row: Item, allowed: string[]) {
    setBusyId(row.id);
    try {
      await action(chat.id, "mcp.authorize", { id: row.id, allowed });
      refresh();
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
                  <Collapsible className="w-full pt-1">
                    <CollapsibleTrigger className="text-xs font-medium">
                      工具授权（{allowed.length}/{tools.length}）
                    </CollapsibleTrigger>
                    <CollapsibleContent className="grid gap-1.5 pt-2">
                      <div className="flex gap-2 pb-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            updateAllowed(
                              row,
                              tools.map((t) => t.name),
                            )
                          }
                        >
                          全部启用
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => updateAllowed(row, [])}
                        >
                          全部取消
                        </Button>
                      </div>
                      {tools.map((tool) => (
                        <Label key={tool.name} className="items-start gap-2">
                          <Checkbox
                            disabled={busy}
                            checked={allowed.includes(tool.name)}
                            onCheckedChange={(checked) =>
                              updateAllowed(
                                row,
                                checked === true
                                  ? [...allowed, tool.name]
                                  : allowed.filter((n) => n !== tool.name),
                              )
                            }
                          />
                          <span>
                            {tool.name}
                            {tool.description ? ` · ${tool.description}` : ""}
                          </span>
                        </Label>
                      ))}
                    </CollapsibleContent>
                  </Collapsible>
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
