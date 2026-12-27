import { useMutation, useQuery } from "@tanstack/react-query";
import { LogOut, QrCode, RefreshCw } from "lucide-react";
import type { WeixinChannelStatus } from "../../../../packages/contracts/weixin.ts";
import { api, flash, query } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { confirmChoice } from "../components/Decision";
import { Button } from "../components/ui/button";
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

export function WeixinSettings({
  title,
  embedded = false,
}: {
  title?: string;
  embedded?: boolean;
}) {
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
    mutationFn: (changes: { enabled?: boolean }) =>
      api<WeixinChannelStatus>(basePath, changes),
    onSuccess: updateCache,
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

  return (
    <>
      {!embedded && (
        <div className="settings-heading">
          <h2>{title || "微信"}</h2>
          <span
            role="status"
            className="channel-status"
            data-online={status.connected && !status.tokenStale}
          >
            {connectionLabel(status)}
          </span>
        </div>
      )}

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

      <SettingsGroup title="微信">
        <SettingRow
          title="连接状态"
          note={
            status.configured
              ? `已绑定你的微信号${status.botId ? ` (${status.botId})` : ""}`
              : "扫码即可绑定，无需公网服务器，仅收发你与机器人的私聊。"
          }
        >
          <span
            role="status"
            className="channel-status"
            data-online={status.connected && !status.tokenStale}
          >
            {connectionLabel(status)}
          </span>
        </SettingRow>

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

        <SettingRow title="账号登录">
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

        {(scanning ||
          status.login.state === "expired" ||
          status.login.state === "error") && (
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
    </>
  );
}
