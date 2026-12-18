import { permissionNotice } from "../../../packages/contracts/permissions.ts";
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
const modes: Record<string, string> = {
  "read-only": "只读",
  "workspace-write": "工作区写入",
  "agent-full-access": "完全访问",
  bypassPermissions: "跳过审批",
  acceptEdits: "允许编辑",
  autoEdit: "自动编辑",
  plan: "仅规划",
  default: "默认权限",
  auto: "Auto",
  full: "Full Access",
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
    queryFn: () => api<Controls>(`conversations/${chat.id}/options`),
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
  const controls = options.data || {};
  const provider = (id: string) =>
    data.providerNames[id.split("/")[1]] || id.split("/")[1];
  const choices = (key: keyof Controls) =>
    (controls[key]?.options || []).map(({ value, name, description }) => ({
      value,
      ...(builtin && key === "permission" ? { description } : {}),
      label:
        (key === "effort"
          ? levels[value]
          : key === "permission"
            ? builtin
              ? name
              : backend === "codex" && value === "agent"
                ? "自动审核"
                : modes[value]
            : undefined) ||
        name ||
        value,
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
          if (
            permission &&
            !["read-only", "plan", "ask", "default"].includes(value)
          ) {
            const selected = group.options.find(
              (option) => option.value === value,
            );
            if (
              !(await confirmChoice(
                (builtin && permissionNotice(value)) ||
                  `切换到「${items.find((item) => item.value === value)?.label}」后，${labelOf(backend)} 可能会直接执行操作。${selected?.description || ""}`,
                { title: "更改权限", accept: "确认切换" },
              ))
            )
              return;
          }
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
      <div className="permission-slot">
        {options.isError ? (
          <small title={options.error.message}>选项不可用</small>
        ) : (
          control("permission")
        )}
      </div>
    </>
  );
}
