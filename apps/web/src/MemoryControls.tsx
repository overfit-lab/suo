import { memoryLabels } from "../../../packages/contracts/policies";
import { action, type Item } from "./api";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Button } from "./components/ui/button";
import { askValue, confirmAction } from "./components/Decision";
import { Label } from "./components/ui/label";
import { Input } from "./components/ui/input";

export function MemoryScope({ chat, row }: { chat: Item; row?: Item }) {
  return (
    <Label>
      使用范围
      <NativeSelect
        aria-label="记忆使用范围"
        name="scope"
        value={row?.scope}
        onChange={
          row
            ? (e) => {
                const scope = e.currentTarget.value;
                confirmAction(
                  `将这条记忆移至「${memoryLabels[scope]}」？`,
                  () =>
                    action(chat.id, "memory.move", {
                      id: row.id,
                      expectedRevision: row.revision,
                      scope,
                    }),
                );
              }
            : undefined
        }
      >
        {Object.entries(memoryLabels)
          .filter(([k]) => k !== "project" || chat.projectId)
          .map(([scope, name]) => (
            <NativeSelectOption key={scope} value={scope}>
              {name}
            </NativeSelectOption>
          ))}
      </NativeSelect>
    </Label>
  );
}
export function MemoryFields({ chat }: { chat: Item }) {
  return (
    <>
      <Label>
        名称
        <Input name="key" maxLength={160} placeholder="选填，方便以后查找" />
      </Label>
      <MemoryScope chat={chat} />
      <small>
        个人记忆适用于所有私人聊天。按需引用的记忆只在规则选中或主动查找时使用。
      </small>
    </>
  );
}
export function MemoryControls({ chat, row }: { chat: Item; row: Item }) {
  const update = (op: string, fields = {}) =>
    action(chat.id, `memory.${op}`, {
      id: row.id,
      expectedRevision: row.revision,
      ...fields,
    });
  return (
    <>
      {row.status === "proposed" && (
        <Button size="sm" onClick={() => update("confirm")}>
          确认
        </Button>
      )}
      {row.status === "confirmed" && (
        <>
          <MemoryScope chat={chat} row={row} />
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              const title = await askValue("修改记忆", row.title, {
                accept: "保存",
              });
              if (title?.trim()) await update("update", { title });
            }}
          >
            编辑
          </Button>
        </>
      )}
      {row.status !== "proposed" && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            update(row.status === "archived" ? "restore" : "archive")
          }
        >
          {row.status === "archived" ? "恢复" : "归档"}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => confirmAction("忘记这条记忆？", () => update("forget"))}
      >
        忘记
      </Button>
    </>
  );
}
