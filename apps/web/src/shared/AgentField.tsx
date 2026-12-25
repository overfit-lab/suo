import { useQuery } from "@tanstack/react-query";
import { labelOf } from "../../../../packages/contracts/labels.ts";
import { parseBackend } from "../../../../packages/contracts/models.ts";
import { api } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { useBackendControls } from "./useBackendControls";
import { Label } from "../components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";

export function agentTitle(value: string) {
  const parsed = parseBackend(value);
  return parsed.transport === "pi" && parsed.provider
    ? `${parsed.provider} · ${labelOf(value)}`
    : labelOf(value);
}

export type AgentSelection = {
  agent?: string;
  model?: string;
  effort?: string;
};

export function AgentField({
  value,
  model,
  effort,
  title,
  trigger,
  change,
}: {
  value?: string;
  model?: string;
  effort?: string;
  title: string;
  trigger?: string;
  change: (next: AgentSelection) => void;
}) {
  const background = trigger !== "message.received";
  const { data = [], isLoading } = useQuery({
    queryKey: queryKeys.agents(background),
    queryFn: () => api<string[]>(`agents?background=${background}`),
  });
  const controls = useBackendControls(value || "", model || "", effort || "");
  const fallback = trigger === "task.dispatched" ? "跟随任务" : "跟随聊天";

  return (
    <div className="grid gap-2">
      <NativeSelect
        size="sm"
        aria-label={title}
        value={value ?? ""}
        disabled={isLoading}
        onChange={(event) => {
          const next = event.target.value || undefined;
          change({ agent: next, model: undefined, effort: undefined });
        }}
      >
        <NativeSelectOption value="">{fallback}</NativeSelectOption>
        {value && !data.includes(value) && (
          <NativeSelectOption value={value} disabled>
            {agentTitle(value)} · 暂不可用
          </NativeSelectOption>
        )}
        {data.map((name) => (
          <NativeSelectOption key={name} value={name}>
            {agentTitle(name)}
          </NativeSelectOption>
        ))}
      </NativeSelect>

      {controls.isExternal && (controls.loading || controls.modelSupported) && (
        <Label>
          模型
          <NativeSelect
            size="sm"
            aria-label={`${title} · 模型`}
            value={controls.modelValue}
            disabled={controls.loading || !controls.modelSupported}
            onChange={(event) => {
              const nextModel = event.target.value || undefined;
              change({ agent: value, model: nextModel, effort: undefined });
            }}
          >
            {controls.loading ? (
              <NativeSelectOption value="">正在获取模型列表…</NativeSelectOption>
            ) : (
              controls.modelItems.map((item) => (
                <NativeSelectOption key={item.value} value={item.value}>
                  {item.label}
                </NativeSelectOption>
              ))
            )}
          </NativeSelect>
        </Label>
      )}

      {value && (controls.loading || controls.effortSupported) && (
        <Label>
          思考强度
          <NativeSelect
            size="sm"
            aria-label={`${title} · 思考强度`}
            value={controls.effortValue}
            disabled={controls.loading || !controls.effortSupported}
            onChange={(event) => {
              const nextEffort = event.target.value || undefined;
              change({ agent: value, model, effort: nextEffort });
            }}
          >
            {controls.loading ? (
              <NativeSelectOption value="">正在获取支持档位…</NativeSelectOption>
            ) : (
              controls.effortItems.map((item) => (
                <NativeSelectOption key={item.value} value={item.value}>
                  {item.label}
                </NativeSelectOption>
              ))
            )}
          </NativeSelect>
        </Label>
      )}
    </div>
  );
}
