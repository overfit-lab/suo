import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChannelStatus } from "../../../../packages/contracts/index.ts";
import type { WeixinChannelStatus } from "../../../../packages/contracts/weixin.ts";
import { api, type ShellSnapshot } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { QqSettings } from "./QqSettings";
import { WeixinSettings } from "./WeixinSettings";
import "./weixin-settings.css";

type ChannelId = "weixin" | "qq";

export function ChannelSettings({
  data,
  title,
}: {
  data: ShellSnapshot;
  title: string;
}) {
  const [active, setActive] = useState<ChannelId>("weixin");
  const { data: weixin } = useQuery({
    queryKey: queryKeys.weixin(),
    queryFn: () => api<WeixinChannelStatus>("channels/weixin"),
  });
  const { data: qq } = useQuery({
    queryKey: queryKeys.qq(),
    queryFn: () => api<ChannelStatus>("channels/qq"),
  });

  const tabs: { id: ChannelId; label: string; online: boolean }[] = [
    {
      id: "weixin",
      label: "微信",
      online: !!(weixin?.connected && !weixin?.tokenStale),
    },
    {
      id: "qq",
      label: "QQ 机器人",
      online: !!qq?.connected,
    },
  ];

  return (
    <>
      <h2>{title}</h2>
      <div className="channel-tabs" role="tablist" aria-label="消息通道">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="channel-tab"
            aria-selected={active === tab.id}
            onClick={() => setActive(tab.id)}
          >
            <span className="channel-tab-dot" data-online={tab.online} />
            {tab.label}
          </button>
        ))}
      </div>
      {active === "weixin" && <WeixinSettings embedded />}
      {active === "qq" && <QqSettings data={data} title="QQ 机器人" />}
    </>
  );
}
