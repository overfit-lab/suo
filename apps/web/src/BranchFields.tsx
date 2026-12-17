import {
  operationNames,
  branchNames,
  parentsFor,
  phaseNames,
  type Phase,
  type Parent,
} from "../../../packages/contracts/behavior";
import { eventNames } from "../../../packages/contracts/policies";
import { Label } from "./components/ui/label";
import { Input } from "./components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { options } from "./TreeNodes";
import type { Item } from "./api";
import type { Draft } from "./treeDraft";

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
export function ParentField({
  spec,
  change,
}: {
  spec: Draft["spec"];
  change: (parent: Parent) => void;
}) {
  return (
    <Label>
      所在位置
      <NativeSelect
        value={spec.parent}
        onChange={(event) => change(event.target.value as Parent)}
      >
        {parentsFor(spec.phase).map((id) => (
          <NativeSelectOption key={id} value={id}>
            {branchNames[id]}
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
  const phases = (Object.keys(phaseNames) as Phase[]).filter(
    (item) => item !== "event" && parentsFor(item).includes(parent),
  );
  const event = phase === "event";
  const custom = event && !Object.hasOwn(eventNames, on);
  const action = phase.includes("action");
  const choices = action && !Object.hasOwn(operationNames, on);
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
          {events && options(eventNames)}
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
            onChange={(e) => change(e.target.value)}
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
            {options(operationNames)}
            <NativeSelectOption value="">自定义操作</NativeSelectOption>
          </NativeSelect>
        </Label>
      )}
      {choices && (
        <Label>
          操作名称
          <Input value={on} onChange={(e) => change(e.target.value)} />
        </Label>
      )}
    </>
  );
}
