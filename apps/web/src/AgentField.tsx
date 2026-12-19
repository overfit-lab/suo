import { useQuery } from "@tanstack/react-query";
import { labelOf } from "../../../packages/contracts/labels.ts";
import { api } from "./api";
import { confirmChoice } from "./components/Decision";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";

export function agentTitle(value: string) {
  return value.startsWith("pi/")
    ? `${value.split("/")[1]} · ${labelOf(value)}`
    : labelOf(value);
}

export function AgentField({
  value,
  title,
  trigger,
  change,
  shared,
}: {
  value?: string;
  title: string;
  trigger?: string;
  change: (value?: string) => void;
  shared?: boolean;
}) {
  const background = trigger !== "message.received";
  const { data = [], isLoading } = useQuery({
    queryKey: ["agents", background],
    queryFn: () => api<string[]>(`agents?background=${background}`),
  });
  const fallback = trigger === "task.dispatched" ? "跟随任务" : "跟随聊天";
  return (
    <NativeSelect
      size="sm"
      aria-label={title}
      value={value ?? ""}
      disabled={isLoading}
      onChange={async (event) => {
        const next = event.target.value;
        if (shared || next) {
          const detail = next
            ? `将相关内容交给 ${agentTitle(next)} 处理`
            : `恢复为「${fallback}」`;
          if (
            !(await confirmChoice(
              `${shared ? "此设置对所有聊天生效。" : ""}允许${detail}？`,
              { title, accept: "确认" },
            ))
          )
            return;
        }
        change(next || undefined);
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
  );
}
