import {
  eventIds,
  isEventId,
  isOperationId,
  operationIds,
  phaseIds,
  parentsFor,
  type Phase,
  type Parent,
} from "../../../packages/contracts/behavior";
import { eventNames, operationNames, phaseNames } from "./treeNames";
import { Label } from "./components/ui/label";
import { Input } from "./components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { options } from "./TreeNodes";
import type { Item } from "./api";

export function ScopeField({
  chats,
  value,
  change,
}: {
  chats: Item[];
  value?: string;
  change: (id: string | undefined) => void;
}) {
  return (
    <Label>
      适用范围
      <NativeSelect
        value={value || ""}
        onChange={(event) => change(event.target.value || undefined)}
      >
        <NativeSelectOption value="">所有聊天</NativeSelectOption>
        {chats.map((row) => (
          <NativeSelectOption key={row.id} value={row.id}>
            仅 {row.title}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Label>
  );
}
export function TriggerField({
  parent,
  phase,
  on,
  change,
  changePhase,
}: {
  parent: Parent;
  phase: Phase;
  on: string;
  change: (value: string) => void;
  changePhase: (phase: Phase, event?: string) => void;
}) {
  const events = parentsFor("event").includes(parent);
  const phases = phaseIds.filter(
    (item) => item !== "event" && parentsFor(item).includes(parent),
  );
  const event = phase === "event";
  const custom = event && !isEventId(on);
  const action = phase.includes("action");
  const choices = action && !isOperationId(on);
  const eventChoices = eventIds.filter((id) => id !== "message");
  return (
    <>
      <Label>
        触发时机
        <NativeSelect
          value={event ? (custom ? "" : on) : phase}
          onChange={(e) => {
            const value = e.target.value;
            if (phases.includes(value as Phase)) changePhase(value as Phase);
            else if (event) change(value);
            else changePhase("event", value);
          }}
        >
          {events && options(eventNames, eventChoices)}
          {events && (
            <NativeSelectOption value="">自定义事件</NativeSelectOption>
          )}
          {phases.map((value) => (
            <NativeSelectOption key={value} value={value}>
              {phaseNames[value]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Label>
      {custom && (
        <Label>
          事件名称
          <Input
            value={on}
            placeholder="填写已接入的事件名称"
            onValueChange={change}
          />
        </Label>
      )}
      {action && (
        <Label>
          操作
          <NativeSelect
            value={choices ? "" : on}
            onChange={(e) => change(e.target.value)}
          >
            {options(operationNames, operationIds)}
            <NativeSelectOption value="">自定义操作</NativeSelectOption>
          </NativeSelect>
        </Label>
      )}
      {choices && (
        <Label>
          操作名称
          <Input value={on} onValueChange={change} />
        </Label>
      )}
    </>
  );
}
