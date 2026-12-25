import { useState, useEffect, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box, Plus } from "lucide-react";
import openai from "@lobehub/icons-static-svg/icons/openai.svg";
import anthropic from "@lobehub/icons-static-svg/icons/anthropic.svg";
import google from "@lobehub/icons-static-svg/icons/google-color.svg";
import deepseek from "@lobehub/icons-static-svg/icons/deepseek-color.svg";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg";
import openrouter from "@lobehub/icons-static-svg/icons/openrouter-color.svg";
import xai from "@lobehub/icons-static-svg/icons/xai.svg";
import kimi from "@lobehub/icons-static-svg/icons/kimi-color.svg";
import minimax from "@lobehub/icons-static-svg/icons/minimax-color.svg";
import zai from "@lobehub/icons-static-svg/icons/zai.svg";
import mistral from "@lobehub/icons-static-svg/icons/mistral-color.svg";
import groq from "@lobehub/icons-static-svg/icons/groq.svg";
import type { Providers } from "../../../../packages/runtimes/providers.ts";
import {
  formatPiBackend,
  parseBackend,
} from "../../../../packages/contracts/models.ts";
import { action, api, flash, refresh } from "../api/api";
import type { Workspace } from "../main";
import { providerQueryKeys, queryKeys } from "../api/queryKeys";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { Skeleton } from "../components/ui/skeleton";
import { confirmChoice } from "../components/Decision";
import {
  Choice,
  SettingLink,
  SettingRow,
  SettingsGroup,
} from "./SettingsParts";

const logos: Record<string, string> = {
  openai,
  anthropic,
  google,
  deepseek,
  "opencode-go": opencode,
  openrouter,
  xai,
  "moonshotai-cn": kimi,
  "minimax-cn": minimax,
  zai,
  mistral,
  groq,
};
const protocols = [
  { value: "openai-completions", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
];
type Provider = ReturnType<Providers["providers"]>[number];
function Logo({ id }: { id: string }) {
  return logos[id] ? (
    <img
      className={
        "provider-logo " +
        (["openai", "anthropic", "opencode-go", "xai", "zai", "groq"].includes(
          id,
        )
          ? "monochrome"
          : "")
      }
      src={logos[id]}
      alt=""
    />
  ) : (
    <Box />
  );
}
export function useProviders() {
  return useQuery({
    queryKey: queryKeys.providers(),
    queryFn: () => api<Provider[]>("providers"),
  });
}
export function ProviderSettings(work: Workspace) {
  const { chat, data, provider, show } = work;
  const { data: rows, error, refetch } = useProviders();
  const agent = chat.backend || data.preferences["agent.default"];
  const parsedAgent = parseBackend(agent);
  const current =
    parsedAgent.transport === "pi" ? (parsedAgent.provider ?? "") : "";
  const open = (id?: string) => show("settings", "models", id);
  if (error) return <Button onClick={() => refetch()}>重新加载模型服务</Button>;
  if (!rows)
    return (
      <div aria-label="正在读取模型服务" aria-busy="true">
        <Skeleton className="h-9 w-32 mb-6" />
        <Skeleton className="h-52" />
      </div>
    );
  if (provider) {
    const entry = rows.find((row) => row.id === provider);
    return (
      <>
        {entry || provider === "new" ? (
          <ProviderForm
            key={provider}
            entry={entry}
            work={work}
            agent={agent}
          />
        ) : (
          <p>该服务不存在或已删除。</p>
        )}
      </>
    );
  }
  const group = (title: string, items: Provider[]) =>
    items.length > 0 && (
      <SettingsGroup title={title}>
        {items.map((row) => (
          <SettingLink
            key={row.id}
            title={row.name}
            icon={<Logo id={row.id} />}
            onClick={() => open(row.id)}
            status={
              <>
                {current === row.id && (
                  <Badge variant="secondary">当前使用</Badge>
                )}
                {row.connected && current !== row.id && (
                  <Badge variant="secondary">已配置</Badge>
                )}
                <span>{row.models.length} 个模型</span>
              </>
            }
          />
        ))}
      </SettingsGroup>
    );
  return (
    <div className="provider-list">
      <div className="settings-heading">
        <h2>模型服务</h2>
        <Button variant="outline" size="sm" onClick={() => open("new")}>
          <Plus />
          自定义服务
        </Button>
      </div>
      {group(
        "已配置",
        rows.filter((row) => row.connected),
      )}
      {group(
        "可添加的服务",
        rows.filter((row) => !row.connected),
      )}
    </div>
  );
}
function ProviderForm({
  entry,
  work,
  agent,
}: {
  entry?: Provider;
  work: Workspace;
  agent: string;
}) {
  const { chat, edit, provider } = work;
  const definition = entry?.definition;
  const custom = !entry || !!definition;
  const saved = entry?.keySource === "local";
  const [address, setAddress] = useState(definition?.baseUrl || "");
  const url = address.trim().replace(/\/+$/, "");
  const changedAddress = !!definition && definition.baseUrl !== url;
  const [busy, setBusy] = useState(false);
  const [modelText, setModelText] = useState(
    definition?.models.join("\n") || "",
  );
  const [protocol, setProtocol] = useState<string>(
    definition?.api || protocols[0].value,
  );
  const [chosen, choose] = useState(() => {
    const parsed = parseBackend(agent);
    return parsed.transport === "pi" && parsed.provider === provider
      ? (parsed.model ?? "")
      : "";
  });
  const models = custom
    ? [...new Set(modelText.split(/[\s,，]+/).filter(Boolean))]
    : entry.models;
  const model = models.includes(chosen) ? chosen : models[0] || "";
  const [reasoning, setReasoning] = useState(!!definition?.reasoning);
  const [contextWindow, setContextWindow] = useState(
    String(definition?.contextWindow ?? 128000),
  );
  const [makeDefault, setDefault] = useState(!agent);
  const dirty = () => {
    work.unsaved.current = true;
  };
  useEffect(
    () => () => {
      work.unsaved.current = false;
    },
    [work.unsaved],
  );
  async function sync() {
    await refresh(providerQueryKeys);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const key = String(values.get("key") || "").trim();
    const use =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "use";
    if (!model) return flash("请至少填写一个模型 ID");
    if (!key && (!entry?.connected || changedAddress) && (use || !custom))
      return flash("请填写该地址的密钥");
    if (
      use &&
      !(await confirmChoice(
        `将「${chat.title}」的相关内容发送给 ${custom ? url : entry?.name} 的 ${model}？${makeDefault ? "同时用于使用默认助手的聊天。" : ""}`,
        { title: "使用此模型", accept: "确认使用" },
      ))
    )
      return;
    setBusy(true);
    try {
      let id = provider;
      if (custom) {
        const parsedWindow = Number(contextWindow.trim());
        if (
          !Number.isInteger(parsedWindow) ||
          parsedWindow < 1024 ||
          parsedWindow > 10_000_000
        ) {
          flash("请填写 1024 至 10000000 之间的上下文窗口大小");
          return;
        }
        const result = await api<{ id: string }>("providers", {
          id: entry?.id,
          key,
          definition: {
            name: values.get("name"),
            api: protocol,
            baseUrl: url,
            models,
            reasoning,
            contextWindow: parsedWindow,
          },
        });
        id = result.id;
      } else if (key) await api("keys", { provider: id, key });
      (form.elements.namedItem("key") as HTMLInputElement).value = "";
      await sync();
      if (use) {
        const backend = formatPiBackend(id, model);
        await edit({ backend });
        if (makeDefault)
          await action(chat.id, "config", {
            values: { "agent.default": backend },
          });
      }
      flash(use ? "已切换模型" : "服务设置已保存");
      if (form.isConnected) {
        work.unsaved.current = false;
        work.back();
      }
    } finally {
      setBusy(false);
    }
  }
  async function remove(service: boolean) {
    if (
      !(await confirmChoice(
        service
          ? "删除此服务及本机保存的密钥？使用它的聊天将需要重新选择模型。"
          : entry?.hasEnvironmentKey
            ? "移除本机保存的密钥？梭将改用环境变量中的密钥。"
            : "移除本机保存的密钥？再次使用此服务时需要重新填写。",
        { destructive: true, accept: service ? "删除" : "移除" },
      ))
    )
      return;
    if (service) await api("providers", { id: provider, remove: true });
    else await api("keys", { provider, key: "" });
    await sync();
    work.unsaved.current = false;
    work.back();
    flash(service ? "服务已删除" : "已移除本机密钥");
  }
  return (
    <>
      <div className="settings-heading">
        <h2>
          <Logo id={provider} />
          {entry?.name || "自定义服务"}
        </h2>
        {entry?.connected && <Badge variant="secondary">已配置</Badge>}
      </div>
      {provider === "opencode-go" && (
        <p>
          使用 OpenCode Go 订阅，在 OpenCode 控制台创建 API Key 后填入下方。
        </p>
      )}
      {provider === "deepseek" && (
        <p>直连 DeepSeek 官方 API，使用开放平台的 API Key。</p>
      )}
      <form
        className="provider-form"
        onInput={dirty}
        onSubmit={submit}
        autoComplete="off"
      >
        <fieldset disabled={busy}>
          <SettingsGroup title="连接设置">
            {custom && (
              <>
                <SettingRow title="服务名称">
                  <Input
                    aria-label="服务名称"
                    name="name"
                    required
                    maxLength={60}
                    defaultValue={definition?.name}
                    placeholder="我的模型服务"
                  />
                </SettingRow>
                <SettingRow title="接口协议">
                  <Choice
                    label="接口协议"
                    value={protocol}
                    options={protocols}
                    change={(value) => {
                      dirty();
                      setProtocol(value);
                    }}
                  />
                </SettingRow>
                <SettingRow
                  title="API 地址"
                  note="支持 HTTPS 或本机 HTTP。更换地址后需要重新填写密钥。"
                  stack
                >
                  <Input
                    aria-label="API 地址"
                    type="url"
                    required
                    name="url"
                    placeholder="https://example.com/v1"
                    value={address}
                    onValueChange={setAddress}
                  />
                </SettingRow>
              </>
            )}
            <SettingRow
              title="API Key"
              note={
                changedAddress && saved
                  ? "保存新地址会移除旧密钥。请填写新地址对应的密钥。"
                  : saved
                    ? "密钥已保存在本机。填写新密钥即可替换。"
                    : entry?.keySource === "environment"
                      ? "当前使用环境变量。填写后将优先使用本机保存的密钥。"
                      : "密钥以明文保存在本机，重启后仍可使用。"
              }
              stack
            >
              <Input
                aria-label="API Key"
                name="key"
                type="password"
                maxLength={4096}
                autoComplete="new-password"
                placeholder={
                  entry?.connected && !changedAddress
                    ? "已配置，留空保持不变"
                    : "填入服务商提供的密钥"
                }
              />
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup title="模型偏好">
            {custom && (
              <SettingRow title="模型 ID 列表" note="每行填写一个模型 ID" stack>
                <Textarea
                  aria-label="模型 ID 列表"
                  required
                  placeholder="输入模型 ID"
                  value={modelText}
                  onValueChange={setModelText}
                />
              </SettingRow>
            )}
            <SettingRow title="使用的模型">
              <Choice
                label="使用的模型"
                value={model}
                options={models.map((value) => ({ value, label: value }))}
                change={(value) => {
                  dirty();
                  choose(value);
                }}
                searchable={models.length > 15}
                placeholder="请先填写模型 ID"
              />
            </SettingRow>
            {custom && (
              <>
                <SettingRow
                  title="上下文窗口"
                  note="单位为 tokens，如 128000、200000、1000000"
                >
                  <Input
                    aria-label="上下文窗口"
                    type="number"
                    min={1024}
                    max={10000000}
                    step={1024}
                    required
                    value={contextWindow}
                    onValueChange={setContextWindow}
                    placeholder="128000"
                  />
                </SettingRow>
                <SettingRow title="支持调整推理强度">
                  <Switch
                    aria-label="支持调整推理强度"
                    checked={reasoning}
                    onCheckedChange={(value) => {
                      dirty();
                      setReasoning(value);
                    }}
                  />
                </SettingRow>
              </>
            )}
            <SettingRow
              title="同时设为默认助手"
              note="仅在选择「保存并使用」时生效"
            >
              <Switch
                aria-label="同时设为默认助手"
                checked={makeDefault}
                onCheckedChange={(value) => {
                  dirty();
                  setDefault(value);
                }}
              />
            </SettingRow>
          </SettingsGroup>
          <div className="provider-actions">
            <Button type="submit" value="save" variant="outline">
              仅保存
            </Button>
            <Button type="submit" value="use">
              保存并使用
            </Button>
          </div>
          {(saved || definition) && (
            <div className="provider-actions remove-service">
              {saved && (
                <Button
                  variant="ghost"
                  className="red"
                  onClick={() => remove(false)}
                >
                  移除密钥
                </Button>
              )}
              {definition && (
                <Button
                  variant="ghost"
                  className="red"
                  onClick={() => remove(true)}
                >
                  删除服务
                </Button>
              )}
            </div>
          )}
        </fieldset>
      </form>
    </>
  );
}
