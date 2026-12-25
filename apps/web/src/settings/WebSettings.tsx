import { useState } from "react";
import { labelOf } from "../../../../packages/contracts/labels.ts";
import {
  prefValue,
  searchProviderSettingIds,
  searchProviderSettingLabels,
  webRoute,
} from "../../../../packages/contracts/settings.ts";
import {
  searchProviders,
  webRouteIds,
  webRouteLabels,
  type SearchProviderId,
} from "../../../../packages/contracts/web.ts";
import { api, flash, refresh, type ShellSnapshot, type WebSettingsSnapshot } from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { useWebSettings } from "../api/queries";
import {
  Choice,
  PreferenceInput,
  SettingsGroup,
  SettingRow,
} from "./SettingsParts";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { confirmChoice } from "../components/Decision";
function SearchKey({
  service,
}: {
  service: WebSettingsSnapshot["searchServices"][number];
}) {
  const [pending, busy] = useState(false);
  const provider = searchProviders[service.id as SearchProviderId];
  const name = provider?.label ?? service.id;
  async function save(value: string) {
    busy(true);
    try {
      await api("search-keys", { provider: service.id, key: value });
      void refresh(keysForDomains("webSettings", "shell"));
      flash(value ? "已保存搜索密钥" : "已移除本地密钥");
    } finally {
      busy(false);
    }
  }
  return (
    <SettingRow
      stack
      title={name}
      note={
        service.local
          ? "已保存在本机"
          : service.environment
            ? "正在使用环境变量"
            : (provider?.note ?? "未设置")
      }
    >
      <form
        className="search-key"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const value = String(new FormData(form).get("key") || "").trim();
          if (!value) return;
          await save(value);
          form.reset();
        }}
      >
        <Input
          type="password"
          name="key"
          required
          autoComplete="new-password"
          aria-label={name + " 密钥"}
          maxLength={4096}
          placeholder={service.local ? "输入新密钥以更换" : "输入 API 密钥"}
        />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {service.local ? "更换" : "保存"}
        </Button>
        {service.local && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={async () => {
              if (
                await confirmChoice(
                  service.environment
                    ? "将继续使用环境变量中的密钥。"
                    : "已保存的密钥将从这台设备上移除。",
                  { title: `移除 ${name} 的本地密钥？`, accept: "移除" },
                )
              )
                await save("");
            }}
          >
            移除
          </Button>
        )}
      </form>
    </SettingRow>
  );
}
export function WebSettings({
  data,
  save,
}: {
  data: ShellSnapshot;
  save: (key: string, value: string) => Promise<void>;
}) {
  const webSettings = useWebSettings();
  const searchServices = webSettings.data?.searchServices ?? [];
  const prefs = data.preferences;
  const [selected, select] = useState(data.backends[0]);
  const backend = data.backends.includes(selected)
    ? selected
    : data.backends[0];
  const current = searchServices.find((p) => p.local || p.environment);
  const provider = prefValue(prefs, "search.provider");
  return (
    <>
      <SettingsGroup title="搜索与浏览">
        <SettingRow
          title="搜索服务"
          note={
            provider === "auto"
              ? `当前使用 ${current ? searchProviderSettingLabels[current.id] ?? current.id : searchProviderSettingLabels.exa + " 公共服务"}。搜索词会发送给该服务。`
              : provider === "off"
                ? "关闭梭的搜索，并要求外部助手停用搜索。"
                : "只使用选定的服务。搜索词会发送给该服务。"
          }
        >
          <Choice
            label="搜索服务"
            value={provider}
            options={searchProviderSettingIds.map((value) => ({
              value,
              label: searchProviderSettingLabels[value],
            }))}
            change={(v) => save("search.provider", v)}
          />
        </SettingRow>
        <SettingRow
          title="读取网页"
          note="读取公开链接的正文，不运行网页脚本。"
        >
          <Switch
            aria-label="读取网页"
            checked={prefValue(prefs, "web.fetch") === "on"}
            onCheckedChange={(v) => save("web.fetch", v ? "on" : "off")}
          />
        </SettingRow>
        <SettingRow
          title="使用浏览器"
          note="按需打开动态页面。点击和填写内容前会征求你的同意，本轮结束后清除浏览记录。"
        >
          <Switch
            aria-label="使用浏览器"
            checked={prefValue(prefs, "web.browser") === "on"}
            onCheckedChange={(v) => save("web.browser", v ? "on" : "off")}
          />
        </SettingRow>
        <SettingRow
          stack
          title="允许访问本地与局域网地址"
          note="默认只访问公网地址。填写主机或端口（逗号分隔，如 localhost, 127.0.0.1:3000, *.local）后，网页读取、浏览器和订阅会放行这些地址。"
        >
          <PreferenceInput
            label="允许访问本地与局域网地址"
            value={prefValue(prefs, "web.localAllowlist")}
            hint="localhost, 127.0.0.1:3000, *.local"
            maxLength={1000}
            save={(v) => save("web.localAllowlist", v)}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="搜索密钥">
        {searchServices.map((service) => (
          <SearchKey key={service.id} service={service} />
        ))}
      </SettingsGroup>
      {backend && (
        <SettingsGroup title="外部助手">
          <SettingRow
            title="选择助手"
            note="每个助手单独设置，下次对话时生效。"
          >
            <Choice
              label="选择外部助手"
              value={backend}
              options={data.backends.map((value) => ({
                value,
                label: labelOf(value),
              }))}
              change={select}
            />
          </SettingRow>
          {(["search", "browser"] as const).map((kind) => {
            const key = `web.${backend}.${kind}`;
            const title = kind === "search" ? "网络搜索" : "网页浏览";
            const off = kind === "search" && provider === "off";
            return (
              <SettingRow
                key={key}
                title={title}
                note={
                  off
                    ? "已在上方关闭搜索。"
                    : kind === "browser"
                      ? "使用梭时遵循上方的网页读取与浏览器开关。"
                      : "选用助手自带搜索时，服务与费用由该助手决定。"
                }
              >
                <Choice
                  label={labelOf(backend) + " " + title}
                  disabled={off}
                  value={off ? "off" : webRoute(prefs, backend, kind)}
                  options={webRouteIds.map((value) => ({
                    value,
                    label: webRouteLabels[value],
                  }))}
                  change={(v) => save(key, v)}
                />
              </SettingRow>
            );
          })}
          <p className="web-access-note">
            梭能限制自己提供的工具，并向 Codex 和 Claude Code
            发送原生搜索配置。外部应用的其他联网方式仍由该应用和系统控制。
          </p>
        </SettingsGroup>
      )}
    </>
  );
}
