import { useState, type FormEvent } from "react";
import { action, ApiError, flash, refresh, type Item } from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";

type Transport = "streamable-http" | "stdio";

export type McpEditTarget = {
  id: string;
  title: string;
  config: {
    transport: Transport;
    url?: string;
    headerKeys?: string[];
    oauth?: {
      enabled?: boolean;
      clientId?: string;
      hasClientSecret?: boolean;
      scope?: string;
    };
    command?: string;
    args?: string[];
    cwd?: string;
    envKeys?: string[];
  };
};

function parseKeyValueLines(
  text: string,
  separator: ":" | "=",
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf(separator);
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

export function McpFormDialog({
  chat,
  open,
  editing,
  onClose,
}: {
  chat: Item;
  open: boolean;
  editing: McpEditTarget | null;
  onClose: () => void;
}) {
  const isEdit = !!editing;
  const initCfg = editing?.config;
  const [transport, setTransport] = useState<Transport>(
    initCfg?.transport ?? "streamable-http",
  );
  const [title, setTitle] = useState(editing?.title ?? "");
  const [url, setUrl] = useState(initCfg?.url ?? "");
  const [headersText, setHeadersText] = useState("");
  const [clearHeaders, setClearHeaders] = useState(false);
  const [clientId, setClientId] = useState(initCfg?.oauth?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [scope, setScope] = useState(initCfg?.oauth?.scope ?? "");
  const [command, setCommand] = useState(initCfg?.command ?? "");
  const [argsText, setArgsText] = useState((initCfg?.args ?? []).join("\n"));
  const [cwd, setCwd] = useState(initCfg?.cwd ?? "");
  const [envText, setEnvText] = useState("");
  const [clearEnv, setClearEnv] = useState(false);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return flash("请填写连接名称");

    let config: Record<string, unknown>;
    if (transport === "streamable-http") {
      const cleanUrl = url.trim();
      if (!cleanUrl) return flash("请填写服务地址");
      const parsedHeaders = parseKeyValueLines(headersText, ":");
      const headers = clearHeaders
        ? {}
        : Object.keys(parsedHeaders).length > 0
          ? parsedHeaders
          : undefined;
      const oauth =
        clientId.trim() || clientSecret.trim() || scope.trim()
          ? {
              ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
              ...(clientSecret.trim()
                ? { clientSecret: clientSecret.trim() }
                : {}),
              ...(scope.trim() ? { scope: scope.trim() } : {}),
            }
          : undefined;
      config = {
        transport: "streamable-http",
        url: cleanUrl,
        ...(headers !== undefined ? { headers } : {}),
        ...(oauth ? { oauth } : {}),
      };
    } else {
      const cleanCmd = command.trim();
      if (!cleanCmd) return flash("请填写启动命令");
      const args = argsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const parsedEnv = parseKeyValueLines(envText, "=");
      const env = clearEnv
        ? {}
        : Object.keys(parsedEnv).length > 0
          ? parsedEnv
          : undefined;
      config = {
        transport: "stdio",
        command: cleanCmd,
        args,
        ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
        ...(env !== undefined ? { env } : {}),
      };
    }

    setSaving(true);
    try {
      if (isEdit && editing) {
        await action(chat.id, "mcp.update", {
          id: editing.id,
          title: cleanTitle,
          config,
        });
        flash("已更新连接");
      } else {
        await action(chat.id, "mcp.add", { title: cleanTitle, config });
        flash("已添加连接");
      }
      void refresh(keysForDomains("automation"));
      onClose();
    } catch (error) {
      if (error instanceof ApiError) return;
      throw error;
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "编辑 MCP 连接" : "添加 MCP 连接"}</DialogTitle>
          <DialogDescription>
            支持远程 HTTP 服务（含 OAuth 授权与自定义请求头）和本地命令服务。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <Label>
            连接名称
            <Input
              value={title}
              onValueChange={setTitle}
              placeholder="例如 github、notion、local_tools"
              maxLength={32}
              required
            />
          </Label>

          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={transport === "streamable-http" ? "default" : "outline"}
              onClick={() => setTransport("streamable-http")}
            >
              HTTP 服务
            </Button>
            <Button
              type="button"
              size="sm"
              variant={transport === "stdio" ? "default" : "outline"}
              onClick={() => setTransport("stdio")}
            >
              本地命令 (Stdio)
            </Button>
          </div>

          {transport === "streamable-http" ? (
            <>
              <Label>
                服务地址 (URL)
                <Input
                  type="url"
                  value={url}
                  onValueChange={setUrl}
                  placeholder="https://example.com/mcp 或 http://127.0.0.1:8080/mcp"
                  required
                />
              </Label>

              <Label>
                自定义请求头（可选，每行一条 Key: Value）
                <Textarea
                  className="code"
                  rows={3}
                  value={headersText}
                  onValueChange={(v) => {
                    setHeadersText(v);
                    if (v.trim()) setClearHeaders(false);
                  }}
                  placeholder={
                    initCfg?.headerKeys?.length
                      ? `已保存：${initCfg.headerKeys.join("、")}（留空保留原值，重新填写将覆盖）`
                      : "Authorization: Bearer sk-...\nX-Api-Key: ..."
                  }
                />
              </Label>
              {isEdit && !!initCfg?.headerKeys?.length && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>已配置请求头：{initCfg.headerKeys.join("、")}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setClearHeaders((v) => !v);
                      setHeadersText("");
                    }}
                  >
                    {clearHeaders ? "取消清空" : "清空已保存请求头"}
                  </Button>
                </div>
              )}

              <Collapsible>
                <CollapsibleTrigger className="text-xs text-muted-foreground">
                  OAuth 高级参数（可选，支持自动注册的服务无需填写）
                </CollapsibleTrigger>
                <CollapsibleContent className="grid gap-2 pt-2">
                  <Label>
                    Client ID
                    <Input
                      value={clientId}
                      onValueChange={setClientId}
                      placeholder="留空则自动动态注册"
                    />
                  </Label>
                  <Label>
                    Client Secret
                    <Input
                      type="password"
                      value={clientSecret}
                      onValueChange={setClientSecret}
                      placeholder={
                        initCfg?.oauth?.hasClientSecret
                          ? "已保存（留空保留原值）"
                          : "可选"
                      }
                    />
                  </Label>
                  <Label>
                    Scope
                    <Input
                      value={scope}
                      onValueChange={setScope}
                      placeholder="留空则由服务端决定"
                    />
                  </Label>
                </CollapsibleContent>
              </Collapsible>
            </>
          ) : (
            <>
              <Label>
                启动命令
                <Input
                  value={command}
                  onValueChange={setCommand}
                  placeholder="例如 npx、uvx、node、python3"
                  required
                />
              </Label>
              <Label>
                命令参数（每行一个）
                <Textarea
                  className="code"
                  rows={3}
                  value={argsText}
                  onValueChange={setArgsText}
                  placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/path/to/dir"}
                />
              </Label>
              <Label>
                工作目录（可选）
                <Input
                  value={cwd}
                  onValueChange={setCwd}
                  placeholder="默认使用当前运行目录"
                />
              </Label>
              <Label>
                环境变量（可选，每行一条 KEY=VALUE）
                <Textarea
                  className="code"
                  rows={3}
                  value={envText}
                  onValueChange={(v) => {
                    setEnvText(v);
                    if (v.trim()) setClearEnv(false);
                  }}
                  placeholder={
                    initCfg?.envKeys?.length
                      ? `已保存：${initCfg.envKeys.join("、")}（留空保留原值，重新填写将覆盖）`
                      : "API_KEY=...\nLOG_LEVEL=info"
                  }
                />
              </Label>
              {isEdit && !!initCfg?.envKeys?.length && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>已配置变量：{initCfg.envKeys.join("、")}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setClearEnv((v) => !v);
                      setEnvText("");
                    }}
                  >
                    {clearEnv ? "取消清空" : "清空已保存变量"}
                  </Button>
                </div>
              )}
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "保存中…" : isEdit ? "保存修改" : "添加连接"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
