import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleUserRound, Clock3, Pencil, Plus, Trash2 } from "lucide-react";
import type { ChannelStatus } from "../../../packages/contracts/index.ts";
import {
  addQqAllowedUser,
  QQ_OPENID_MAX_LENGTH,
  removeQqAllowedUser,
} from "../../../packages/contracts/qq.ts";
import { api, query, refresh, timestamp, type Snapshot } from "./api";
import { SettingsGroup, SettingRow } from "./SettingsParts";
import { IconButton } from "./components/Actions";
import { confirmChoice } from "./components/Decision";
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
import "./qq-settings.css";

type Edit =
  | { type: "credentials"; enable: boolean }
  | { type: "account"; openid: string };
type Changes = Partial<
  Pick<ChannelStatus, "enabled" | "appId" | "sandbox" | "allowedUsers">
> & { appSecret?: string };
const path = "channels/qq";
const queryKey = [path];

function connection(status: ChannelStatus) {
  if (!status.enabled) return "未启用";
  if (!status.configured) return "待配置";
  if (status.connected) return "已连接";
  return status.running ? "正在连接" : "连接中断";
}

export function QqSettings({ data, title }: { data: Snapshot; title: string }) {
  const [edit, setEdit] = useState<Edit>();
  const { data: status, refetch } = useQuery({
    queryKey,
    queryFn: () => api<ChannelStatus>(path),
    initialData: data.channels?.qq,
    staleTime: 0,
    refetchInterval: 5000,
  });
  const save = useMutation({
    mutationFn: (changes: Changes) => api<ChannelStatus>(path, changes),
    onSuccess: async (next) => {
      await query.cancelQueries({ queryKey });
      query.setQueryData(queryKey, next);
      setEdit(undefined);
      refresh();
    },
  });
  if (!status)
    return <Button onClick={() => refetch()}>重新加载 QQ 设置</Button>;
  const busy = save.isPending;
  const users = status.allowedUsers;
  const recent = status.unauthorizedOpenids.filter(
    ({ openid }) => !users.includes(openid),
  );
  const environment = status.sandbox ? "沙盒环境" : "正式环境";
  const close = () => {
    if (!busy) setEdit(undefined);
  };
  const add = (openid = "") => setEdit({ type: "account", openid });
  async function remove(index: number) {
    if (
      await confirmChoice("移除后，这个账号将失去主对话的访问权限。", {
        title: "移除 QQ 账号？",
        detail: users[index],
        accept: "移除",
        destructive: true,
      })
    )
      save.mutate({ allowedUsers: removeQqAllowedUser(users, index) });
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
          {connection(status)}
        </span>
      </div>
      <SettingsGroup title="连接">
        <SettingRow
          title="启用 QQ 机器人"
          note="在 QQ 里继续主对话，回复只发回提问的账号。"
        >
          <Switch
            aria-label="启用 QQ 机器人"
            disabled={busy}
            checked={status.enabled}
            onCheckedChange={(enabled) => {
              if (enabled && !status.configured)
                setEdit({ type: "credentials", enable: true });
              else save.mutate({ enabled });
            }}
          />
        </SettingRow>
        <SettingRow
          title="机器人凭据"
          note={
            status.configured ? (
              <span className="qq-credentials">
                <span className="qq-id">AppID {status.appId}</span>
                <span>{environment}</span>
              </span>
            ) : (
              "填写 QQ 开放平台提供的 AppID 和 AppSecret。"
            )
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              setEdit({ type: "credentials", enable: status.enabled })
            }
          >
            <Pencil />
            {status.configured ? "编辑" : "配置"}
          </Button>
        </SettingRow>
        {status.enabled && status.lastError && !status.connected && (
          <SettingRow title="请检查机器人凭据和网络连接">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => save.mutate({ enabled: true })}
            >
              重新连接
            </Button>
          </SettingRow>
        )}
      </SettingsGroup>
      <SettingsGroup title="我的 QQ 账号">
        <SettingRow
          title={
            users.length
              ? `已添加 ${users.length} 个账号`
              : "添加你的第一个账号"
          }
          note={
            users.length
              ? "账号共享主对话的记录和权限。"
              : "给机器人发一条消息，即可从「最近联系」添加。"
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => add()}
          >
            <Plus />
            添加账号
          </Button>
        </SettingRow>
        {users.map((id, i) => (
          <div className="setting-row qq-account" key={id}>
            <CircleUserRound aria-hidden />
            <bdi className="qq-id">{id}</bdi>
            <IconButton
              label={`移除账号 ${id}`}
              disabled={busy}
              onClick={() => remove(i)}
            >
              <Trash2 />
            </IconButton>
          </div>
        ))}
      </SettingsGroup>
      {recent.length > 0 && (
        <SettingsGroup title="最近联系">
          {recent.map(({ openid, receivedAt }) => (
            <div className="setting-row qq-account" key={openid}>
              <Clock3 aria-hidden />
              <div className="min-w-0">
                <bdi className="qq-id">{openid}</bdi>
                <time dateTime={new Date(receivedAt).toISOString()}>
                  {timestamp(receivedAt, data.preferences.timezone)}
                </time>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => add(openid)}
              >
                添加
              </Button>
            </div>
          ))}
        </SettingsGroup>
      )}
      <Dialog
        open={!!edit}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {edit && (
          <QqEditor
            edit={edit}
            status={status}
            busy={busy}
            save={save.mutate}
            close={close}
          />
        )}
      </Dialog>
    </>
  );
}

function QqEditor({
  edit,
  status,
  busy,
  save,
  close,
}: {
  edit: Edit;
  status: ChannelStatus;
  busy: boolean;
  save: (changes: Changes) => void;
  close: () => void;
}) {
  const [error, setError] = useState("");
  const [sandbox, setSandbox] = useState(status.sandbox);
  const credentials = edit.type === "credentials";
  const hasSecret = status.secretSource !== "none";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (edit.type === "account") {
      const next = addQqAllowedUser(
        status.allowedUsers,
        String(fields.get("openid")),
      );
      if (next.error) return setError(next.error);
      save({ allowedUsers: next.users });
      return;
    }
    const appId = String(fields.get("appId")).trim();
    const appSecret = String(fields.get("appSecret")).trim();
    if (!appId || (!appSecret && !hasSecret))
      return setError("请填写 AppID 和 AppSecret");
    save({
      enabled: edit.enable,
      appId,
      sandbox,
      ...(appSecret ? { appSecret } : {}),
    });
  }
  async function forget() {
    if (
      await confirmChoice("将移除本机保存的密钥，并停用 QQ 机器人。", {
        title: "移除 AppSecret？",
        accept: "移除",
        destructive: true,
      })
    )
      save({ appSecret: "", enabled: false });
  }
  return (
    <DialogContent className="qq-editor" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{credentials ? "机器人凭据" : "添加 QQ 账号"}</DialogTitle>
        <DialogDescription>
          {credentials
            ? "从 QQ 开放平台获取凭据。"
            : "请只添加你自己的账号。添加后，这个账号可访问主对话的记录和权限。"}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} onInput={() => setError("")}>
        {credentials ? (
          <>
            <Label>
              AppID
              <Input
                name="appId"
                autoComplete="off"
                defaultValue={status.appId}
                maxLength={64}
                required
                placeholder="填写 AppID"
              />
            </Label>
            <Label>
              AppSecret
              <Input
                name="appSecret"
                autoComplete="new-password"
                type="password"
                required={!hasSecret}
                maxLength={512}
                placeholder={
                  hasSecret ? "已配置，留空保持原密钥" : "填写 AppSecret"
                }
              />
            </Label>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="qq-sandbox">沙盒环境</Label>
              <Switch
                id="qq-sandbox"
                checked={sandbox}
                onCheckedChange={setSandbox}
              />
            </div>
          </>
        ) : (
          <Label>
            账号 openid
            <Input
              name="openid"
              autoComplete="off"
              defaultValue={edit.openid}
              maxLength={QQ_OPENID_MAX_LENGTH}
              required
              placeholder="填写账号的 openid"
            />
          </Label>
        )}
        {error && (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        )}
        <DialogFooter>
          {credentials && status.secretSource === "local" && (
            <Button
              className="sm:mr-auto text-destructive"
              variant="ghost"
              disabled={busy}
              onClick={forget}
            >
              移除密钥
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button type="submit" disabled={busy}>
            {busy
              ? "正在保存…"
              : credentials
                ? edit.enable && !status.enabled
                  ? "保存并启用"
                  : "保存"
                : "添加账号"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
