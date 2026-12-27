import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CircleUserRound,
  Clock3,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { WeixinChannelStatus } from "../../../../packages/contracts/weixin.ts";
import {
  addWeixinAllowedUser,
  removeWeixinAllowedUser,
  WEIXIN_USER_ID_MAX_LENGTH,
} from "../../../../packages/contracts/weixin.ts";
import { api, flash, query, timestamp } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { IconButton } from "../components/Actions";
import { confirmChoice } from "../components/Decision";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { SettingRow, SettingsGroup } from "./SettingsParts";
import "./weixin-settings.css";

const basePath = "channels/weixin";
const queryKey = queryKeys.weixin();

function connectionLabel(status: WeixinChannelStatus): string {
  if (status.tokenStale) return "登录已过期";
  if (!status.configured) return "未登录";
  if (!status.enabled) return "已暂停";
  if (status.connected) return "已连接";
  return status.running ? "正在连接" : "连接中断";
}

function loginCaption(state: WeixinChannelStatus["login"]["state"]): string {
  switch (state) {
    case "waiting":
      return "请打开手机微信扫一扫";
    case "scanned":
      return "已扫码，请在手机上点击确认登录";
    case "confirmed":
      return "登录成功，正在建立连接…";
    case "expired":
      return "二维码已过期，请刷新重试";
    case "error":
      return "获取二维码失败，请重试";
    default:
      return "";
  }
}

export function WeixinSettings({ title }: { title: string }) {
  const [addingUser, setAddingUser] = useState(false);
  const [draftUser, setDraftUser] = useState("");

  const { data: status, refetch } = useQuery({
    queryKey,
    queryFn: () => api<WeixinChannelStatus>(basePath),
    refetchInterval: (q) => {
      const state = q.state.data?.login?.state;
      return state === "waiting" || state === "scanned" ? 2_000 : false;
    },
  });

  const updateCache = async (next: WeixinChannelStatus) => {
    await query.cancelQueries({ queryKey });
    query.setQueryData(queryKey, next);
  };

  const save = useMutation({
    mutationFn: (changes: { enabled?: boolean; allowedUsers?: string[] }) =>
      api<WeixinChannelStatus>(basePath, changes),
    onSuccess: async (next) => {
      await updateCache(next);
      setAddingUser(false);
      setDraftUser("");
    },
  });

  const startLogin = useMutation({
    mutationFn: () => api<WeixinChannelStatus>(`${basePath}/login`, {}, "POST"),
    onSuccess: updateCache,
  });

  const cancelLogin = useMutation({
    mutationFn: () =>
      api<WeixinChannelStatus>(`${basePath}/login/cancel`, {}, "POST"),
    onSuccess: updateCache,
  });

  const logout = useMutation({
    mutationFn: () =>
      api<WeixinChannelStatus>(`${basePath}/logout`, {}, "POST"),
    onSuccess: async (next) => {
      await updateCache(next);
      flash("已退出微信登录");
    },
  });

  if (!status) {
    return <Button onClick={() => refetch()}>重新加载微信设置</Button>;
  }

  const busy =
    save.isPending ||
    startLogin.isPending ||
    cancelLogin.isPending ||
    logout.isPending;
  const scanning =
    status.login.state === "waiting" || status.login.state === "scanned";
  const users = status.allowedUsers;
  const recent = status.unauthorizedUsers.filter(
    ({ userId }) => !users.includes(userId),
  );

  async function handleLogout() {
    if (
      await confirmChoice("退出后会清除本地凭据并停止接收微信消息。", {
        title: "退出微信登录？",
        accept: "退出登录",
        destructive: true,
      })
    ) {
      logout.mutate();
    }
  }

  async function handleRemoveUser(index: number) {
    if (
      await confirmChoice("移除后，这个账号将无法通过微信访问主对话。", {
        title: "移除允许的微信账号？",
        detail: users[index],
        accept: "移除",
        destructive: true,
      })
    ) {
      save.mutate({ allowedUsers: removeWeixinAllowedUser(users, index) });
    }
  }

  function handleAddSubmit(event: FormEvent) {
    event.preventDefault();
    const id = draftUser.trim();
    if (!id) return;
    save.mutate({ allowedUsers: addWeixinAllowedUser(users, id) });
  }

  return (
    <>
      <div className="settings-heading">
        <h2>{title}</h2>
        <span
          role="status"
          className="channel-status"
          data-online={status.connected && !status.tokenStale}
        >
          {connectionLabel(status)}
        </span>
      </div>

      {status.tokenStale && (
        <div className="weixin-banner is-warn" role="alert">
          <span>微信登录凭据已失效，请重新扫码以恢复消息收发。</span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => startLogin.mutate()}
          >
            <QrCode />
            重新扫码
          </Button>
        </div>
      )}

      {status.lastError && !status.tokenStale && (
        <div className="weixin-banner" role="alert">
          <span>{status.lastError}</span>
        </div>
      )}

      <SettingsGroup title="连接与登录">
        <SettingRow
          title="启用微信通道"
          note="在微信私聊里继续主对话，支持文字、图片、文件、引用与审批确认。"
        >
          <Switch
            aria-label="启用微信通道"
            disabled={busy || !status.configured}
            checked={status.enabled}
            onCheckedChange={(enabled) => save.mutate({ enabled })}
          />
        </SettingRow>

        <SettingRow
          title="微信账号"
          note={
            status.configured
              ? `已绑定机器人${status.botId ? ` (${status.botId})` : ""}`
              : "扫码即可绑定，无需配置公网服务器或回调地址。"
          }
        >
          <div className="weixin-actions">
            <Button
              size="sm"
              variant={status.configured ? "outline" : "default"}
              disabled={busy}
              onClick={() => startLogin.mutate()}
            >
              <QrCode />
              {status.configured ? "重新扫码" : "微信扫码登录"}
            </Button>
            {status.configured && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={handleLogout}
              >
                <LogOut />
                退出
              </Button>
            )}
          </div>
        </SettingRow>

        {(scanning || status.login.state === "expired" || status.login.state === "error") && (
          <div className="weixin-qr-box" data-suo-slot="weixin-qr-box">
            {status.login.qrDataUrl && scanning && (
              <img
                src={status.login.qrDataUrl}
                alt="微信登录二维码"
                className="weixin-qr-img"
                width={200}
                height={200}
              />
            )}
            <p className="weixin-qr-caption">
              {loginCaption(status.login.state)}
              {status.login.error ? `：${status.login.error}` : ""}
            </p>
            <div className="weixin-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => startLogin.mutate()}
              >
                <RefreshCw />
                刷新二维码
              </Button>
              {scanning && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => cancelLogin.mutate()}
                >
                  取消
                </Button>
              )}
            </div>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="允许访问的账号">
        <SettingRow
          title="已授权用户"
          note="扫码登录的账号会自动加入白名单；留空时仅允许已绑定的消息通过。"
          stack
        >
          <div className="weixin-user-list">
            {users.length === 0 ? (
              <p className="weixin-muted">暂无已授权账号</p>
            ) : (
              users.map((userId, index) => (
                <div key={userId} className="weixin-user-row">
                  <CircleUserRound aria-hidden="true" />
                  <code className="weixin-user-id">{userId}</code>
                  <IconButton
                    label={`移除 ${userId}`}
                    disabled={busy}
                    onClick={() => void handleRemoveUser(index)}
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              ))
            )}
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setDraftUser("");
                  setAddingUser(true);
                }}
              >
                <Plus />
                添加微信用户 ID
              </Button>
            </div>
          </div>
        </SettingRow>

        {recent.length > 0 && (
          <SettingRow
            title="最近未授权来信"
            note="点击「允许」将其加入白名单。"
            stack
          >
            <div className="weixin-user-list">
              {recent.map(({ userId, lastSeen }) => (
                <div key={userId} className="weixin-user-row">
                  <Clock3 aria-hidden="true" />
                  <code className="weixin-user-id">{userId}</code>
                  <span className="weixin-muted">{timestamp(lastSeen)}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      save.mutate({
                        allowedUsers: addWeixinAllowedUser(users, userId),
                      })
                    }
                  >
                    允许
                  </Button>
                </div>
              ))}
            </div>
          </SettingRow>
        )}
      </SettingsGroup>

      <Dialog
        open={addingUser}
        onOpenChange={(open) => {
          if (!open && !busy) setAddingUser(false);
        }}
      >
        <DialogContent>
          <form onSubmit={handleAddSubmit}>
            <DialogHeader>
              <DialogTitle>添加允许的微信账号</DialogTitle>
              <DialogDescription>
                输入对方发送消息时记录的微信用户 ID。
              </DialogDescription>
            </DialogHeader>
            <div className="weixin-dialog-field">
              <Label htmlFor="weixin-user-id-input">微信用户 ID</Label>
              <Input
                id="weixin-user-id-input"
                autoFocus
                value={draftUser}
                maxLength={WEIXIN_USER_ID_MAX_LENGTH}
                placeholder="例如：wxid_..."
                onValueChange={setDraftUser}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setAddingUser(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={busy || !draftUser.trim()}>
                添加
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
