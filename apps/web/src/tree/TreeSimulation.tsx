import { useEffect, useState } from "react";
import { CheckCircle2, CircleDashed, Play, RotateCcw, XCircle } from "lucide-react";
import {
  approvalTypeIds,
  contextKindIds,
  type ContextKind,
  type Phase,
} from "../../../../packages/contracts/behavior.ts";
import { conversationVisibility } from "../../../../packages/contracts/conversation.ts";
import { permissionValues } from "../../../../packages/contracts/permissions.ts";
import type { Limits } from "../../../../packages/contracts/learning";
import { api, ApiError, flash, type Item } from "../api/api";
import { TriggerField } from "./BranchFields";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { Textarea } from "../components/ui/textarea";
import {
  approvalNames,
  contextKindNames,
  permissionNames,
  visibilityNames,
} from "./treeNames";
import { options, states } from "./TreeNodes";
import { LIFE_CONVERSATION } from "./treeDraft";
import { triggerDefaults } from "./treeTriggers";
import { ancestors, type Model, type TreeItem } from "./treeModel";
import { deriveProbeForItem } from "./treeProbe";

export type Step = { path: string; status: string; text?: string };

function StepIcon({ status }: { status: string }) {
  if (status === "success")
    return <CheckCircle2 size={14} className="bt-trace-ok" aria-hidden="true" />;
  if (status === "failure")
    return <XCircle size={14} className="bt-trace-fail" aria-hidden="true" />;
  return <CircleDashed size={14} className="bt-trace-unk" aria-hidden="true" />;
}

export function TreeSimulation({
  conversations,
  item,
  model,
  limits,
  autoRun = false,
  steps,
  result,
  select,
}: {
  conversations: Item[];
  item?: TreeItem;
  model: Model;
  limits: Limits;
  autoRun?: boolean;
  steps?: Step[];
  result: (steps?: Step[]) => void;
  select: (item: TreeItem) => void;
}) {
  const [conversationId, setConversation] = useState(LIFE_CONVERSATION);
  const initial = deriveProbeForItem(model, item, limits);
  const [trigger, setTrigger] = useState<{
    phase: Phase | "approval";
    on: string;
  }>(() => ({ phase: initial.phase, on: initial.on }));
  const [text, setText] = useState(initial.text);
  const [contextKind, setContextKind] = useState<ContextKind>(
    initial.contextKind,
  );
  const [permission, setPermission] = useState(initial.permission);
  const [shared, setShared] = useState(initial.shared);
  const [facts, setFacts] = useState(() =>
    Object.keys(initial.facts).length
      ? JSON.stringify(initial.facts, null, 2)
      : "",
  );
  const [busy, lock] = useState(false);
  const { on, phase } = trigger;

  async function simulate() {
    let extra: Record<string, any>;
    try {
      extra = JSON.parse(facts.trim() || "{}");
      if (!extra || Array.isArray(extra) || typeof extra !== "object")
        throw new Error();
    } catch {
      return flash("请用 JSON 对象填写事实");
    }
    const scenario =
      phase === "context"
        ? {
            context: { kind: contextKind, ...extra.context },
            conversation: {
              ...(permission ? { permission } : {}),
              visibility: shared ? "shared" : "private",
              ...extra.conversation,
            },
          }
        : {};
    lock(true);
    try {
      const trace = await api<Step[]>("tree/simulate", {
        conversationId,
        phase,
        on,
        facts: {
          ...extra,
          ...scenario,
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

  useEffect(() => {
    if (autoRun) void simulate();
  }, [autoRun]);

  const hits = steps?.filter((step) => !model.byId.get(step.path)?.children);
  const passedCount = hits?.filter((s) => s.status === "success").length ?? 0;

  return (
    <fieldset className="bt-form" disabled={busy} onChange={() => result()}>
      <section className="bt-section bt-section-first">
        <h3>模拟场景</h3>
        <Label>
          仿真对话
          <NativeSelect
            value={conversationId}
            onChange={(event) => setConversation(event.target.value)}
          >
            {conversations.map((row) => (
              <NativeSelectOption key={row.id} value={row.id}>
                {row.title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Label>
        {phase === "approval" ? (
          <Label>
            权限请求
            <NativeSelect
              value={on}
              onChange={(e) => setTrigger({ phase, on: e.target.value })}
            >
              {options(approvalNames, approvalTypeIds)}
            </NativeSelect>
          </Label>
        ) : (
          <TriggerField
            parent="root"
            phase={phase}
            on={on}
            change={(on) => setTrigger({ on, phase })}
            changePhase={(phase, event) =>
              setTrigger({
                phase,
                on: event ?? triggerDefaults("root", phase).on,
              })
            }
          />
        )}
        {phase === "context" && (
          <>
            <Label>
              执行场景
              <NativeSelect
                value={contextKind}
                    onChange={(event) => {
                      const next = contextKindIds.find(
                        (kind) => kind === event.target.value,
                      );
                      if (next) setContextKind(next);
                    }}
              >
                {options(contextKindNames, contextKindIds)}
              </NativeSelect>
            </Label>
            <Label>
              权限模式
              <NativeSelect
                value={permission}
                onChange={(event) => setPermission(event.target.value)}
              >
                <NativeSelectOption value="">跟随聊天设置</NativeSelectOption>
                {options(permissionNames, permissionValues)}
              </NativeSelect>
            </Label>
            <Label>
              聊天类型
              <NativeSelect
                value={shared ? "shared" : "private"}
                onChange={(event) => setShared(event.target.value === "shared")}
              >
                {options(visibilityNames, conversationVisibility)}
              </NativeSelect>
            </Label>
          </>
        )}
        <Label>
          示例消息
          <Input value={text} onValueChange={setText} />
        </Label>
        <details open={!!facts.trim()} className="bt-disclosure">
          <summary>补充仿真条件</summary>
          <Label>
            条件（JSON）
            <Textarea
              rows={3}
              value={facts}
              placeholder={'{"quiet":true}'}
              onValueChange={setFacts}
            />
          </Label>
        </details>
        <div className="bt-actions">
          <Button disabled={!on} onClick={simulate}>
            <Play size={14} aria-hidden="true" />
            运行
          </Button>
          {steps && (
            <Button variant="ghost" onClick={() => result()}>
              <RotateCcw size={14} aria-hidden="true" />
              清除
            </Button>
          )}
        </div>
      </section>

      {hits && (
        <section className="bt-section bt-results" aria-live="polite">
          <div className="bt-heading">
            <h2>
              执行轨迹{" "}
              <span className="bt-count">
                命中 {passedCount} / {hits.length}
              </span>
            </h2>
          </div>
          {!hits.length && <p>没有命中节点</p>}
          <div className="bt-trace-list">
            {hits.map((step) => {
              const target = model.byId.get(step.path);
              if (!target) return null;
              const trail = [...ancestors(model, target.id)]
                .reverse()
                .map((id) => model.byId.get(id)?.title);
              return (
                <button
                  type="button"
                  key={step.path}
                  className="bt-trace-row"
                  data-signal={step.status}
                  onClick={() => select(target)}
                >
                  <StepIcon status={step.status} />
                  <span className="bt-trace-body">
                    <span className="bt-trace-path">{trail.join(" › ")}</span>
                    <small>
                      {states[step.status]}
                      {step.text ? ` · ${step.text}` : ""}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </fieldset>
  );
}
