import { memoryLabels } from "../../../packages/contracts/policies";
import { useMemoryCatalog } from "./MemoryList";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Label } from "./components/ui/label";
import { Checkbox } from "./components/ui/checkbox";
import { Input } from "./components/ui/input";
import { ArrowLeft, ArrowRight, Plus, Trash2 } from "lucide-react";
import { action } from "./api";
import { IconButton, Dropdown } from "./components/Actions";
import { Button } from "./components/ui/button";
import { confirmChoice } from "./components/Decision";
import { ScopeField, ParentField, TriggerField } from "./BranchFields";
import { triggerDefaults } from "./treeDraft";
import {
  kinds,
  states,
  branches,
  modifiers,
  options,
  summary,
  createNode,
  NodeFields,
} from "./TreeNodes";
import type { TreeEditor } from "./useTreeEditor";
import { useState } from "react";
function Replay({ chat, spec }: { chat: string; spec: TreeEditor["spec"] }) {
  const [report, set] = useState<{
    matched: number;
    total: number;
    agreed: number;
    unknown: number;
  }>();
  return (
    <>
      <Button
        variant="outline"
        onClick={async () => set(await action(chat, "rule.replay", { spec }))}
      >
        回放当前聊天
      </Button>
      {report && (
        <p>
          近 {report.total} 次事件中匹配 {report.matched} 次，其中{" "}
          {report.agreed} 次与原来的处理方式一致，另有 {report.unknown}{" "}
          次信息不足。
        </p>
      )}
    </>
  );
}
export function TreeInspector({
  data,
  chat,
  saved,
  draft,
  path,
  focus,
  preview,
  trial,
  testing,
  test,
  sample,
  example,
  conflict,
  check,
  busy,
  dirty,
  inspector,
  spec,
  on,
  phase,
  skills,
  current,
  siblings,
  index,
  load,
  change,
  update,
  replace,
  patch,
  move,
  removeNode,
  append,
  simulate,
  types,
}: TreeEditor) {
  const { data: catalog = [] } = useMemoryCatalog(
    chat.id,
    data.cursor,
    current?.type === "inject",
  );
  return (
    <>
      {" "}
      <div
        className="tree-inspector"
        ref={inspector}
        role="region"
        aria-label="节点属性"
        tabIndex={0}
      >
        {testing ? (
          <>
            <h2>模拟执行</h2>
            <p>
              只检查分支和计划，不发送消息或运行技能。冷却时间按首次触发计算。
            </p>
            <Label>
              {on === "message.received" ? "示例消息" : "示例标题"}
              <Input
                value={sample}
                onChange={(event) => {
                  example(event.target.value);
                  trial(undefined);
                }}
              />
            </Label>
            {on === "calendar.meeting_soon" && (
              <Label>
                <Checkbox
                  checked={conflict}
                  onCheckedChange={(checked) => {
                    check(checked === true);
                    trial(undefined);
                  }}
                />
                与其他日程冲突
              </Label>
            )}
            <Button onClick={simulate} disabled={busy}>
              开始模拟
            </Button>
            {phase === "event" && (
              <Replay key={JSON.stringify(spec)} chat={chat.id} spec={spec} />
            )}
            {preview && (
              <div className="tree-result">
                <b>模拟结果 · {states[preview.status]}</b>
                {preview.plan.map((step, position) => (
                  <p key={position}>
                    {kinds[step.type][0]} · {step.text || summary(step, skills)}
                  </p>
                ))}
              </div>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                test(false);
                trial(undefined);
              }}
            >
              返回编辑
            </Button>
          </>
        ) : current && path ? (
          <>
            <div className="row">
              <h2>节点设置</h2>
              <Button size="sm" variant="ghost" onClick={() => focus(null)}>
                分支设置
              </Button>
            </div>
            <Label>
              节点类型
              <NativeSelect
                value={current.type}
                onChange={async (event) => {
                  const next = event.target.value;
                  if (
                    current.children &&
                    !branches.includes(next) &&
                    !modifiers.includes(next) &&
                    !(await confirmChoice(
                      "替换后将移除子分支，可通过撤销恢复。",
                      { accept: "替换" },
                    ))
                  )
                    return;
                  replace(createNode(next, phase, current));
                }}
              >
                {options(types)}
              </NativeSelect>
            </Label>
            <p>{kinds[current.type][2]}</p>
            {current.type === "inject" && (
              <Label>
                引用记忆
                <NativeSelect
                  aria-label="引用记忆"
                  value={current.memory?.[0] || ""}
                  onChange={(e) =>
                    patch({
                      memory: e.target.value ? [e.target.value] : undefined,
                    })
                  }
                >
                  <NativeSelectOption value="">仅使用文字</NativeSelectOption>
                  {catalog
                    .filter((m) => m.status === "confirmed")
                    .map((m) => (
                      <NativeSelectOption key={m.id} value={m.id}>
                        {memoryLabels[m.scope]} · {m.name || m.title}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </Label>
            )}
            <NodeFields node={current} skills={skills} patch={patch} />
            {branches.includes(current.type) && (
              <Dropdown
                align="start"
                items={Object.entries(types).map(([type, label]) => ({
                  label,
                  onClick: () => append(path, type),
                }))}
              >
                <Button variant="outline">
                  <Plus />
                  添加子节点
                </Button>
              </Dropdown>
            )}
            {modifiers.includes(current.type) && (
              <Button
                variant="outline"
                onClick={() => replace(current.children![0])}
              >
                移除此层，保留子节点
              </Button>
            )}
            {siblings.length > 1 && (
              <div className="row">
                <IconButton
                  label="向左移"
                  disabled={!index}
                  onClick={() => move(-1)}
                >
                  <ArrowLeft />
                </IconButton>
                <IconButton
                  label="向右移"
                  disabled={index === siblings.length - 1}
                  onClick={() => move(1)}
                >
                  <ArrowRight />
                </IconButton>
              </div>
            )}
            {removeNode ? (
              <Button
                variant="ghost"
                size="sm"
                className="red"
                onClick={removeNode}
              >
                <Trash2 />
                删除节点
              </Button>
            ) : (
              saved.id && (
                <p>
                  移除此节点会清空整条
                  {saved.spec.parent === "root" ? "分支" : "规则"}
                  。请使用上方的删除按钮。
                </p>
              )
            )}
          </>
        ) : (
          <>
            <h2>分支设置</h2>
            <Label>
              名称
              <Input
                maxLength={120}
                value={draft.title}
                onChange={(event) =>
                  change({ ...draft, title: event.target.value })
                }
              />
            </Label>
            <ScopeField
              chats={data.chats}
              value={spec.scope?.conversationId}
              change={(conversationId) =>
                update({ scope: { ...spec.scope, conversationId } })
              }
            />
            {spec.scope?.workspaceId && <p>仅处理指定项目的事件。</p>}
            <ParentField spec={spec} change={(parent) => update({ parent })} />
            <TriggerField
              key={`${draft.id}-${phase}`}
              parent={spec.parent}
              phase={phase}
              on={on}
              change={(on) => update({ on, dedupeBy: undefined })}
              changePhase={async (next, event) => {
                const config = triggerDefaults(spec.parent, next);
                if (event !== undefined) config.on = event;
                if (next.includes("action") && phase.includes("action"))
                  config.on = on;
                if (
                  [phase, next].some((key) =>
                    ["context", "before_action"].includes(key),
                  )
                ) {
                  if (
                    !(await confirmChoice(
                      "切换运行阶段会替换现有节点。可通过撤销恢复。",
                      { accept: "切换阶段" },
                    ))
                  )
                    return;
                  const first =
                    next === "context"
                      ? "inject"
                      : next === "before_action"
                        ? "ask"
                        : "remind";
                  update({ ...config, root: createNode(first, next) });
                } else update(config);
              }}
            />
            <Label>
              执行顺序
              <Input
                type="number"
                value={spec.order}
                onChange={(event) =>
                  update({ order: Number(event.target.value) })
                }
              />
            </Label>
            <p>点击画布上的节点编辑。顺序值较小的分支先运行。</p>
            {draft.id && (
              <Button
                variant="outline"
                disabled={dirty || busy}
                onClick={async () => {
                  const next = await action(
                    chat.id,
                    draft.enabled ? "rule.disable" : "rule.enable",
                    { id: draft.id, expectedRevision: draft.revision },
                  );
                  load(next);
                }}
              >
                {draft.enabled ? "暂停规则" : "启用规则"}
              </Button>
            )}
          </>
        )}
        {dirty && (
          <Button variant="ghost" onClick={() => load(saved)}>
            放弃修改
          </Button>
        )}
      </div>
    </>
  );
}
