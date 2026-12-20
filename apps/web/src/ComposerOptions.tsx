import {
  permissionControl,
  permissionNotice,
} from "../../../packages/contracts/permissions.ts";
import { useQuery } from "@tanstack/react-query";
import { Brain, ChevronDown, ShieldCheck, Box } from "lucide-react";
import { RadioMenu } from "./components/Actions";
import { Choice } from "./SettingsParts";
import { Button } from "./components/ui/button";
import { confirmChoice } from "./components/Decision";
import { api, assistantSetup } from "./api";
import { labelOf } from "../../../packages/contracts/labels.ts";
import type { Controls } from "../../../packages/runtimes/options.ts";
import type { Workspace } from "./main";

const levels: Record<string, string> = {
  off: "关闭",
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  auto: "自动",
};
export function ComposerOptions({
  chat,
  data,
  edit,
  show,
  panel,
}: Pick<Workspace, "chat" | "data" | "edit" | "show" | "panel">) {
  const backend = chat.backend || data.preferences["agent.default"];
  const builtin = backend?.startsWith("pi/");
  const options = useQuery({
    queryKey: ["options", chat.id, backend, chat.model],
    queryFn: () =>
      api<Controls>(
        `conversations/${chat.id}/options` +
          (chat.id === "new"
            ? "?" + new URLSearchParams({ backend, model: chat.model ?? "" })
            : ""),
      ),
    enabled: !!backend && !panel,
    staleTime: 300000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const models = useQuery({
    queryKey: ["models"],
    queryFn: () => api<string[]>("models"),
    enabled: builtin && !!data.keys.length && !panel,
    staleTime: 300000,
  });
  const controls: Controls = options.data ?? { permission: permissionControl };
  const provider = (id: string) =>
    data.providerNames[id.split("/")[1]] || id.split("/")[1];
  const choices = (key: keyof Controls) =>
    (controls[key]?.options || []).map(({ value, name, description }) => ({
      value,
      ...(key === "permission" ? { description } : {}),
      label: (key === "effort" && levels[value]) || name || value,
    }));
  const modelList = builtin
    ? (models.data || [])
        .filter((id) => data.keys.includes(id.split("/")[1]))
        .map((value) => ({
          value,
          label: labelOf(value),
          group: provider(value),
        }))
    : choices("model");
  const model = builtin ? backend : chat.model || controls.model?.currentValue;
  const modelTitle =
    modelList.find((entry) => entry.value === model)?.label ||
    (builtin ? labelOf(backend) : model || labelOf(backend));
  async function switchModel(value: string) {
    if (builtin) {
      if (
        value.split("/")[1] !== backend.split("/")[1] &&
        !(await confirmChoice(
          `允许将这段聊天的相关内容发送到 ${provider(value)}？`,
          { title: "更换模型服务", accept: "确认切换" },
        ))
      )
        return;
      await edit({ backend: value });
    } else await edit({ backend, model: value });
  }
  function control(key: "effort" | "permission") {
    const group = controls[key];
    if (!group) return null;
    const permission = key === "permission";
    const title = permission ? "权限模式" : "推理强度";
    const current = chat[key] || group.currentValue;
    const items = choices(key);
    if (
      !permission &&
      !group.currentValue &&
      !items.some((item) => !item.value)
    )
      items.unshift({ value: "", label: "默认" });
    const display =
      items.find((item) => item.value === current)?.label || "默认";
    return (
      <RadioMenu
        align={permission ? "end" : "start"}
        label={title}
        value={current}
        options={items}
        change={async (value) => {
          const notice = permission && permissionNotice(value);
          if (
            notice &&
            !(await confirmChoice(notice, {
              title: "更改权限",
              accept: "确认切换",
            }))
          )
            return;
          await edit({ backend, [key]: value || null });
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          className={key + "-picker"}
          aria-label={title}
          title={`${title} · ${display}`}
        >
          {permission ? <ShieldCheck /> : <Brain />}
          <span className="truncate">{display}</span>
          <ChevronDown />
        </Button>
      </RadioMenu>
    );
  }
  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      className="assistant-picker"
      aria-label="切换模型"
      title={
        backend
          ? (builtin ? provider(backend) : labelOf(backend)) +
            " · " +
            modelTitle
          : assistantSetup(data).title
      }
      disabled={!!backend && !modelList.length}
      onClick={
        !backend ? () => show("设置", assistantSetup(data).section) : undefined
      }
    >
      <Box className="model-symbol" />
      <span className="truncate">{modelTitle}</span>
      {!!modelList.length && <ChevronDown />}
    </Button>
  );
  return (
    <>
      {modelList.length > 12 ? (
        <Choice
          trigger={trigger}
          label="模型"
          value={model}
          searchable
          options={modelList.map((entry) => ({
            value: entry.value,
            label:
              entry.label +
              (builtin && data.keys.length > 1
                ? ` · ${provider(entry.value)}`
                : ""),
          }))}
          change={switchModel}
        />
      ) : modelList.length ? (
        <RadioMenu
          label="模型"
          value={model}
          options={modelList}
          change={switchModel}
        >
          {trigger}
        </RadioMenu>
      ) : (
        trigger
      )}
      {control("effort")}
      <div className="permission-slot">{control("permission")}</div>
    </>
  );
}
