import { providerIds, type Provider } from "../../../packages/contracts/tree";
import type { Node } from "../../../packages/behavior/index.ts";
import { Checkbox } from "./components/ui/checkbox";
import { Label } from "./components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { useMemoryCatalog } from "./MemoryList";
import { providerNames } from "./treeNames";

export function TreeInjectFields({
  scope,
  cursor,
  node,
  patch,
}: {
  scope: string;
  cursor: number;
  node: Node;
  patch: (fields: Record<string, unknown>) => void;
}) {
  const { data: catalog = [] } = useMemoryCatalog(
    scope,
    cursor,
    node.type === "inject",
  );
  if (node.type !== "inject") return null;
  const selected = new Set((node.providers ?? []) as Provider[]);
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
      <Label>
        引用记忆
        <NativeSelect
          value={node.memory?.[0] || ""}
          onChange={(event) =>
            patch({
              memory: event.target.value ? [event.target.value] : undefined,
            })
          }
        >
          <NativeSelectOption value="">仅按资料来源或文字</NativeSelectOption>
          {catalog
            .filter((entry) => entry.status === "confirmed")
            .map((entry) => (
              <NativeSelectOption key={entry.id} value={entry.id}>
                {entry.title}
              </NativeSelectOption>
            ))}
        </NativeSelect>
      </Label>
    </>
  );
}
