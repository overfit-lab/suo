import { useState } from "react";
import { api, ApiError, flash, type Item } from "./api";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { Textarea } from "./components/ui/textarea";
import { TriggerField } from "./BranchFields";
import { states } from "./TreeNodes";
import { triggerDefaults } from "./treeDraft";
import { ancestors, type Model, type TreeItem } from "./treeModel";

export type Step = { path: string; status: string; text?: string };

export function TreeSimulation({
  currentChat,
  chats,
  item,
  model,
  steps,
  result,
  select,
}: {
  currentChat: string;
  chats: Item[];
  item?: TreeItem;
  model: Model;
  steps?: Step[];
  result: (steps?: Step[]) => void;
  select: (item: TreeItem) => void;
}) {
  const [chat, setChat] = useState(
    item?.draft?.spec.scope?.conversationId ?? currentChat,
  );
  const [trigger, setTrigger] = useState(() => {
    const { on, phase } =
      item?.draft?.spec ?? triggerDefaults(item?.group ?? "root");
    return { on: item?.entry?.trigger ?? on, phase };
  });
  const [text, setText] = useState("");
  const [facts, setFacts] = useState("");
  const [busy, lock] = useState(false);
  const { on, phase } = trigger;
  async function simulate() {
    let extra;
    try {
      extra = JSON.parse(facts.trim() || "{}");
      if (!extra || Array.isArray(extra) || typeof extra !== "object")
        throw new Error();
    } catch {
      return flash("请用 JSON 对象填写事实");
    }
    lock(true);
    try {
      const trace = await api<Step[]>("tree/simulate", {
        chat,
        phase,
        on,
        facts: {
          ...extra,
          event: { text, title: text, ...extra.event, kind: on },
          action: { status: "completed", ...extra.action, name: on },
        },
      });
      result(trace);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    } finally {
      lock(false);
    }
  }
  const hits = steps?.filter((step) => !model.byId.get(step.path)?.children);
  return (
    <fieldset className="bt-form" disabled={busy} onChange={() => result()}>
      <Label>
        仿真聊天
        <NativeSelect
          value={chat}
          onChange={(event) => setChat(event.target.value)}
        >
          {chats.map((row) => (
            <NativeSelectOption key={row.id} value={row.id}>
              {row.title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Label>
      <TriggerField
        parent="root"
        phase={phase}
        on={on}
        change={(on) => setTrigger({ on, phase })}
        changePhase={(phase, event) =>
          setTrigger({ phase, on: event ?? triggerDefaults("root", phase).on })
        }
      />
      <Label>
        示例消息
        <Input value={text} onChange={(event) => setText(event.target.value)} />
      </Label>
      <details>
        <summary>补充仿真条件</summary>
        <Label>
          条件（JSON）
          <Textarea
            rows={3}
            value={facts}
            placeholder={'{"quiet":true}'}
            onChange={(event) => setFacts(event.target.value)}
          />
        </Label>
      </details>
      <div className="bt-actions">
        <Button disabled={!on} onClick={simulate}>
          运行
        </Button>
        {steps && (
          <Button variant="ghost" onClick={() => result()}>
            清除
          </Button>
        )}
      </div>
      {hits && (
        <div className="bt-results" aria-live="polite">
          <h2>仿真结果</h2>
          {!hits.length && <p>没有命中节点</p>}
          {hits.map((step) => {
            const target = model.byId.get(step.path);
            if (!target) return null;
            const trail = [...ancestors(model, target.id)]
              .reverse()
              .map((id) => model.byId.get(id)?.title);
            return (
              <button key={step.path} onClick={() => select(target)}>
                {trail.join(" › ")}
                <small>
                  {states[step.status]} {step.text}
                </small>
              </button>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
