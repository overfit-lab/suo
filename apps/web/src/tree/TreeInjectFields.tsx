import {
  isProviderId,
  providerIds,
  type Provider,
} from "../../../../packages/contracts/tree.ts";
import type { Node } from "../../../../packages/behavior/index.ts";
import { Trash2 } from "lucide-react";
import { IconButton } from "../components/Actions";
import { Checkbox } from "../components/ui/checkbox";
import { Label } from "../components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { useMemoryCatalog } from "../library/MemoryList";
import { providerNames } from "./treeNames";
import { nodeLimits } from "./treeNodeModel";

export function TreeInjectFields({
  scope,
  node,
  patch,
}: {
  scope: string;
  node: Node;
  patch: (fields: Record<string, unknown>) => void;
}) {
  const { data: catalog = [] } = useMemoryCatalog(
    scope,
    node.type === "inject",
  );
  if (node.type !== "inject") return null;
  const selected = new Set<Provider>(
    (node.providers ?? []).filter(isProviderId),
  );
  function toggleProvider(id: Provider, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    patch({
      providers: next.size
        ? providerIds.filter((key) => next.has(key))
        : undefined,
    });
  }
  const memory: string[] = Array.isArray(node.memory)
    ? node.memory.filter(
        (value: unknown): value is string => typeof value === "string",
      )
    : [];
  const confirmed = catalog.filter((entry) => entry.status === "confirmed");
  const memoryLabel = (id: string) =>
    confirmed.find((entry) => entry.id === id)?.content ?? id;
  function setMemory(next: string[]) {
    patch({ memory: next.length ? next : undefined });
  }
  function replaceMemory(index: number, id: string) {
    setMemory(memory.map((item, position) => (position === index ? id : item)));
  }
  const remaining = confirmed.filter((entry) => !memory.includes(entry.id));
  return (
    <>
      <div className="bt-provider-group" role="group" aria-label="资料来源">
        <span className="bt-field-label">资料来源</span>
        <div className="bt-provider-grid">
          {providerIds.map((id) => (
            <label key={id} className="bt-provider-option">
              <Checkbox
                checked={selected.has(id)}
                onCheckedChange={(state) => toggleProvider(id, state === true)}
              />
              <span>{providerNames[id]}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="bt-provider-group" role="group" aria-label="引用记忆">
        <span className="bt-field-label">
          引用记忆（{memory.length}/{nodeLimits.memoryMax}）
        </span>
        {memory.map((id, index) => (
          <div key={`${index}-${id}`} className="bt-cond-value-row">
            <NativeSelect
              size="sm"
              aria-label={`第 ${index + 1} 条引用记忆`}
              value={id}
              onChange={(event) => {
                const next = event.target.value;
                if (next) replaceMemory(index, next);
              }}
            >
              {!confirmed.some((entry) => entry.id === id) && (
                <NativeSelectOption value={id}>
                  {id}（不可用）
                </NativeSelectOption>
              )}
              {confirmed.map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>
                  {entry.content}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <IconButton
              size="icon-xs"
              label={`移除引用记忆 ${memoryLabel(id)}`}
              onClick={() =>
                setMemory(memory.filter((_, position) => position !== index))
              }
            >
              <Trash2 size={13} />
            </IconButton>
          </div>
        ))}
        {memory.length < nodeLimits.memoryMax && (
          <Label>
            添加引用记忆
            <NativeSelect
              size="sm"
              value=""
              onChange={(event) => {
                const id = event.target.value;
                if (id && !memory.includes(id)) setMemory([...memory, id]);
              }}
            >
              <NativeSelectOption value="">
                {remaining.length ? "请选择已确认的记忆" : "暂无可添加的记忆"}
              </NativeSelectOption>
              {remaining.map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>
                  {entry.content}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
        )}
      </div>
    </>
  );
}
