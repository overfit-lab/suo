export const searchProviderIds = ["tavily", "brave", "exa"] as const;
export type SearchProviderId = (typeof searchProviderIds)[number];

export const searchProviders: Record<
  SearchProviderId,
  { label: string; env: string; keyless?: boolean; note?: string }
> = {
  tavily: {
    label: "Tavily",
    env: "TAVILY_API_KEY",
  },
  brave: {
    label: "Brave Search",
    env: "BRAVE_API_KEY",
  },
  exa: {
    label: "Exa",
    env: "EXA_API_KEY",
    keyless: true,
    note: "未填写密钥时使用 Exa 公共服务",
  },
};

export const webRouteIds = ["native", "suo", "off"] as const;
export type WebRoute = (typeof webRouteIds)[number];

export const webRouteLabels: Record<WebRoute, string> = {
  native: "助手自带",
  suo: "使用梭",
  off: "关闭",
};
