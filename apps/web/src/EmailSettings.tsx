import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Mail, Pencil, RefreshCw } from "lucide-react";
import {
  inferEmailHosts,
  type EmailConfigureInput,
  type EmailStatus,
} from "../../../packages/contracts/email.ts";
import { api, flash, query, refresh, timestamp, type Snapshot } from "./api";
import { Choice, SettingsGroup, SettingRow } from "./SettingsParts";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { Switch } from "./components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";

const path = "channels/email";
const queryKey = [path];

const wakeOptions = [
  { value: "off", label: "仅记录到收件箱" },
  { value: "all", label: "每封新邮件都提醒并转发" },
];

function connectionLabel(status: EmailStatus) {
  if (!status.enabled) return "未启用";
  if (!status.configured) return "待配置";
  if (status.connected) return "已连接";
  return status.lastError ? "连接失败" : "待同步";
}

export function EmailSettings({
  data,
  title,
}: {
  data: Snapshot;
  title: string;
}) {
  const [editing, setEditing] = useState(false);
  const [enableAfterSave, setEnableAfterSave] = useState(false);
  const [username, setUsername] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [password, setPassword] = useState("");
  const [foldersText, setFoldersText] = useState("INBOX");
  const [drafts, setDrafts] = useState("Drafts");

  const { data: status, refetch } = useQuery({
    queryKey,
    queryFn: () => api<EmailStatus>(path),
    initialData: data.email,
    staleTime: 0,
    refetchInterval: 10_000,
  });

  const save = useMutation({
    mutationFn: (changes: EmailConfigureInput) =>
      api<EmailStatus>(path, changes),
    onSuccess: async (next) => {
      await query.cancelQueries({ queryKey });
      query.setQueryData(queryKey, next);
      setEditing(false);
      setPassword("");
      refresh();
      flash("已保存邮箱设置");
    },
  });

  const poll = useMutation({
    mutationFn: () => api<{ messages: unknown[] }>("channels/email/poll", {}),
    onSuccess: async (res) => {
      await query.invalidateQueries({ queryKey });
      refresh();
      flash(
        res.messages.length > 0
          ? `收到 ${res.messages.length} 封新邮件`
          : "当前没有新邮件",
      );
    },
  });

  if (!status)
    return <Button onClick={() => refetch()}>重新加载邮箱设置</Button>;

  const busy = save.isPending || poll.isPending;

  function openEditor(shouldEnable: boolean) {
    setUsername(status!.username);
    setImapHost(status!.imapHost);
    setSmtpHost(status!.smtpHost);
    setPassword("");
    setFoldersText(status!.folders.join(", "));
    setDrafts(status!.drafts);
    setEnableAfterSave(shouldEnable);
    setEditing(true);
  }

  function handleUsernameChange(next: string) {
    setUsername(next);
    const inferred = inferEmailHosts(next);
    if (inferred.imap && !imapHost) setImapHost(inferred.imap);
    if (inferred.smtp && !smtpHost) setSmtpHost(inferred.smtp);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const folders = foldersText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    save.mutate({
      enabled: enableAfterSave,
      username: username.trim(),
      imapHost: imapHost.trim(),
      smtpHost: smtpHost.trim(),
      ...(password ? { password } : {}),
      folders: folders.length ? folders : ["INBOX"],
      drafts: drafts.trim() || "Drafts",
    });
  }

  return (
    <>
      <div className="settings-heading">
        <h2>{title}</h2>
        <span
          role="status"
          className="qq-status"
          data-online={status.connected}
        >
          {connectionLabel(status)}
        </span>
      </div>

      <SettingsGroup title="邮箱连接">
        <SettingRow
          title="启用电子邮件"
          note="连接后可在对话中搜索、阅读、整理邮件，保存草稿或在确认后发送邮件。"
        >
          <Switch
            aria-label="启用电子邮件"
            disabled={busy}
            checked={status.enabled}
            onCheckedChange={(enabled) => {
              if (enabled && !status.configured) openEditor(true);
              else save.mutate({ enabled });
            }}
          />
        </SettingRow>

        <SettingRow
          title="邮箱账号与服务器"
          note={
            status.configured
              ? `${status.username} · ${status.imapHost} / ${status.smtpHost}`
              : "填写邮箱地址、应用专用密码（或授权码）以及 IMAP / SMTP 服务器。"
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => openEditor(status.enabled)}
          >
            <Pencil />
            {status.configured ? "编辑" : "配置"}
          </Button>
        </SettingRow>

        <SettingRow
          title="新邮件处理方式"
          note="决定同步到新邮件时的通知方式。"
        >
          <Choice
            label="新邮件处理方式"
            value={status.wake}
            disabled={busy}
            options={wakeOptions}
            change={(wake) =>
              save.mutate({ wake: wake === "all" ? "all" : "off" })
            }
          />
        </SettingRow>

        {status.enabled && status.configured && (
          <SettingRow
            title="同步状态"
            note={
              status.lastError
                ? `上次同步失败：${status.lastError}`
                : status.lastChecked
                  ? `上次同步 ${timestamp(status.lastChecked, data.preferences.timezone)}`
                  : `监控文件夹：${status.folders.join("、")}`
            }
          >
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => poll.mutate()}
            >
              <RefreshCw />
              立即同步
            </Button>
          </SettingRow>
        )}
      </SettingsGroup>

      <Dialog open={editing} onOpenChange={(open) => !busy && setEditing(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Mail className="size-4" />
              配置电子邮件
            </DialogTitle>
            <DialogDescription>
              使用 TLS 加密连接 IMAP（993）与 SMTP（465）。QQ 邮箱、163 邮箱请填写授权码。
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-3.5" onSubmit={handleSubmit}>
            <Label>
              邮箱地址
              <Input
                type="email"
                required
                placeholder="you@example.com"
                value={username}
                onValueChange={handleUsernameChange}
                disabled={busy}
              />
            </Label>
            <Label>
              密码 / 授权码
              <Input
                type="password"
                required={status.passwordSource === "none"}
                placeholder={
                  status.passwordSource !== "none"
                    ? "已保存，留空保持不变"
                    : "请输入应用密码或授权码"
                }
                value={password}
                onValueChange={setPassword}
                disabled={busy}
              />
            </Label>
            <div className="grid grid-cols-2 gap-3">
              <Label>
                IMAP 服务器
                <Input
                  required
                  placeholder="imap.example.com"
                  value={imapHost}
                  onValueChange={setImapHost}
                  disabled={busy}
                />
              </Label>
              <Label>
                SMTP 服务器
                <Input
                  required
                  placeholder="smtp.example.com"
                  value={smtpHost}
                  onValueChange={setSmtpHost}
                  disabled={busy}
                />
              </Label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Label>
                监控文件夹（逗号分隔）
                <Input
                  value={foldersText}
                  onValueChange={setFoldersText}
                  disabled={busy}
                />
              </Label>
              <Label>
                草稿箱文件夹
                <Input
                  value={drafts}
                  onValueChange={setDrafts}
                  disabled={busy}
                />
              </Label>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={busy || !username.trim()}>
                保存并验证
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
