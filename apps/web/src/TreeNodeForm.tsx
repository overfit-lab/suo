import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { actionsFor, parentsFor } from "../../../packages/contracts/behavior";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { confirmChoice } from "./components/Decision";
import { ScopeField, TriggerField } from "./BranchFields";
import { TreeInjectFields } from "./TreeInjectFields";
import {
  branches,
  createNode,
  modifiers,
  nodeTypes,
  NodeFields,
  options,
} from "./TreeNodes";
import { TriggerConditions } from "./TreePolicy";
import {
  LIFE_CHAT,
  availableSkills,
  triggerDefaults,
  type Draft,
} from "./treeDraft";
import { nodeKinds } from "./treeKinds";
import { ancestors } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";

export function TreeNodeForm({
  editor,
  childrenSection,
}: {
  editor: TreeEditor;
  childrenSection?: ReactNode;
}) {
  const {
    current,
    node,
    update,
    replace,
    data,
    edit,
    parents,
    reparent,
    original,
    stale,
  } = editor;
  const { draft, path, creating, under } = current!;
  const { spec } = draft;
  const { phase, on, parent } = spec;
  const value = node!;
  const scope = spec.scope?.conversationId || LIFE_CHAT;
  const setSpec = (fields: Partial<Draft["spec"]>) =>
    update({ ...draft, spec: { ...spec, ...fields } });
  const patch = (fields: Record<string, unknown>) =>
    replace({ ...value, ...fields });
  const top = !path.length;
  const name = top ? draft.title : (value.label ?? "");
  const ready =
    draft.title.trim() &&
    on.trim() &&
    (value.type !== "skill" || value.skillId) &&
    (!["inject", "remind", "message"].includes(value.type) ||
      value.providers?.length ||
      value.memory?.length ||
      value.template?.trim());

  const identityFields = (
    <section className="bt-section bt-section-first">
      <h3>{creating ? "节点设置" : "基本信息"}</h3>
      <Label>
        名称
        <Input
          autoFocus={creating}
          value={name}
          maxLength={120}
          required={top}
          placeholder={top ? "节点名称" : nodeKinds[value.type].name}
          onValueChange={(nextValue) =>
            top
              ? update({ ...draft, title: nextValue })
              : patch({ label: nextValue })
          }
        />
      </Label>
      <Label>
        节点类型
        <NativeSelect
          value={value.type}
          onChange={async (event) => {
            const next = event.target.value;
            if (
              value.children &&
              !creating &&
              !branches.includes(next) &&
              !modifiers.includes(next) &&
              !(await confirmChoice("替换后将移除全部子节点。", {
                accept: "替换",
              }))
            )
              return;
            const updated = createNode(
              next,
              phase,
              creating && !value.children ? undefined : value,
              on,
            );
            if (!top && name) updated.label = name;
            replace(updated);
          }}
        >
          {options(nodeTypes(phase))}
        </NativeSelect>
      </Label>
    </section>
  );

  const triggerSection = (
    <TriggerConditions
      editor={editor}
      value={value.when}
      change={(when) => patch({ when })}
    >
      {top && (
        <>
          <TriggerField
            parent={parent}
            phase={phase}
            on={on}
            change={(on) => setSpec({ on, dedupeBy: undefined })}
            changePhase={async (next, event) => {
              const config = triggerDefaults(parent, next);
              if (event !== undefined) config.on = event;
              if (phase.includes("action") && next.includes("action"))
                config.on = on;
              if (actionsFor[phase] !== actionsFor[next]) {
                if (
                  !creating &&
                  !(await confirmChoice(
                    "切换触发时机会替换当前节点和子节点。",
                    { accept: "切换" },
                  ))
                )
                  return;
                setSpec({
                  ...config,
                  root: createNode(actionsFor[next][0], next),
                });
              } else setSpec(config);
            }}
          />
          {creating && phase === "event" && on === "message.received" && (
            <Label>
              消息包含
              <Input
                placeholder="留空匹配所有消息"
                value={edit?.keyword ?? ""}
                onValueChange={editor.setKeyword}
              />
            </Label>
          )}
          <ScopeField
            chats={data.chats}
            value={spec.scope?.conversationId}
            change={(conversationId) =>
              setSpec({ scope: { ...spec.scope, conversationId } })
            }
          />
        </>
      )}
    </TriggerConditions>
  );

  const contentSection = (
    <section className="bt-section">
      <h3>执行内容</h3>
      <TreeInjectFields
        scope={scope}
        cursor={data.cursor}
        node={value}
        patch={patch}
      />
      <NodeFields
        node={value}
        phase={phase}
        trigger={on}
        skills={availableSkills(data.skills)}
        resources={{ schedules: data.schedules, projects: data.projects }}
        patch={patch}
      />
    </section>
  );

  const positionSection = (creating || top) && (
    <section className="bt-section">
      <h3>分支位置</h3>
      <Label>
        上级节点
        <NativeSelect
          value={under}
          onChange={(event) => reparent(event.target.value)}
        >
          {parents
            .filter(
              (item) =>
                creating ||
                (item.group && parentsFor(phase).includes(item.group)),
            )
            .map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {Array.from(ancestors(original, item.id))
                  .reverse()
                  .map((id) => original.byId.get(id)?.title)
                  .join(" › ")}
              </NativeSelectOption>
            ))}
        </NativeSelect>
      </Label>
      {top && (
        <Label>
          执行顺序
          <Input
            type="number"
            step="any"
            value={String(spec.order)}
            onValueChange={(nextValue) =>
              setSpec({ order: Number(nextValue) })
            }
          />
        </Label>
      )}
    </section>
  );

  return (
    <form
      className="bt-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) editor.save();
      }}
    >
      {top && draft.disabledReason && (
        <p role="status" className="bt-status-banner">
          {draft.disabledReason}
        </p>
      )}

      {creating ? (
        <>
          {identityFields}
          {triggerSection}
          {contentSection}
          {positionSection}
        </>
      ) : (
        <Tabs defaultValue="config" className="bt-tabs">
          <TabsList className="bt-tabs-list" aria-label="节点编辑分区">
            <TabsTab value="config" className="bt-tab">
              配置
            </TabsTab>
            <TabsTab value="structure" className="bt-tab">
              结构
            </TabsTab>
          </TabsList>
          <TabsPanel value="config" className="bt-tab-panel">
            <div className="bt-tab-stack">
              {triggerSection}
              {contentSection}
              {childrenSection}
            </div>
          </TabsPanel>
          <TabsPanel value="structure" className="bt-tab-panel">
            <div className="bt-tab-stack">
              {identityFields}
              {positionSection}
              {modifiers.includes(value.type) && (
                <section className="bt-section">
                  <h3>修饰层级</h3>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => replace(value.children![0])}
                  >
                    移除此层，保留子节点
                  </Button>
                </section>
              )}
              {!edit && (
                <section className="bt-section bt-danger-zone">
                  <h3>移除节点</h3>
                  <p>删除后此节点及其子节点将从行为树中移除。</p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="bt-danger-btn"
                    onClick={editor.remove}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    删除节点
                  </Button>
                </section>
              )}
            </div>
          </TabsPanel>
        </Tabs>
      )}

      {stale && <div role="alert">节点已有更新，请取消修改后重新选择。</div>}

      {(creating || edit) && (
        <div className="bt-save-bar" data-suo-slot="tree-save">
          {!creating && <span className="bt-dirty-hint">有未保存的更改</span>}
          <div className="bt-actions">
            <Button size="sm" variant="ghost" onClick={editor.cancel}>
              {creating ? "取消" : "还原"}
            </Button>
            <Button size="sm" type="submit" disabled={!edit || !ready || stale}>
              {creating ? "创建节点" : "保存修改"}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
