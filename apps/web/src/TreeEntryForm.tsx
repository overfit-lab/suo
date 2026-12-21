import { useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import {
  actionsFor,
  branches,
  isPhaseId,
  modifiers,
  type Phase,
} from "../../../packages/contracts/behavior";
import {
  type BuiltinSkill,
  type Guard,
  type TreeEdit,
} from "../../../packages/contracts/tree";
import type { Node } from "../../../packages/behavior/index.ts";
import { AgentField } from "./AgentField";
import { confirmChoice } from "./components/Decision";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { NativeSelect } from "./components/ui/native-select";
import { triggerOf } from "./treeConditions";
import { LIFE_CHAT, availableSkills } from "./treeDraft";
import { nodeKinds } from "./treeKinds";
import { ancestors, type TreeItem } from "./treeModel";
import { builtinSkillNames } from "./treeNames";
import { TreeInjectFields } from "./TreeInjectFields";
import { createNode, NodeFields, nodeTypes, options } from "./TreeNodes";
import { TreePolicy, TriggerConditions } from "./TreePolicy";
import type { TreeEditor } from "./useTreeEditor";

type UpdateEdit = Extract<TreeEdit, { op: "update" }>;

function entryPhase(editor: TreeEditor, item: TreeItem) {
  const path = Array.from(ancestors(editor.model, item.id), (id) =>
    editor.model.byId.get(id)!,
  );
  const { phase, on } = triggerOf(path);
  return {
    rawPhase: phase ?? "event",
    phase: (phase && isPhaseId(phase) ? phase : "event") as Phase,
    on,
  };
}

function initialDraft(item: TreeItem): Node {
  const e = item.entry!;
  return {
    type: e.type,
    template: e.template,
    titleTemplate: e.titleTemplate,
    reason: e.reason,
    agent: e.agent,
    policy: e.policy,
    seconds: e.seconds,
    count: e.count,
    target: e.target,
    providers: e.providers,
    memory: e.memory,
    skillId: e.skillId,
    version: e.version,
    builtin: e.builtin,
    output: e.output,
    path: e.path,
    op: e.op,
    value: e.value,
    ref: e.ref,
  };
}

function buildUpdate(
  item: TreeItem,
  title: string,
  when: Guard | undefined,
  draft: Node,
): UpdateEdit {
  const e = item.entry!;
  const update: UpdateEdit = { op: "update" };
  if (title.trim() !== (e.title ?? "")) update.title = title.trim() || null;
  if (JSON.stringify(when) !== JSON.stringify(e.when))
    update.when = when ?? null;
  if (draft.type !== e.type) update.type = draft.type;
  if (["remind", "message", "inject"].includes(draft.type)) {
    if (draft.template !== undefined) update.template = draft.template;
  }
  if (draft.type === "remind") {
    if ((draft.titleTemplate ?? "") !== (e.titleTemplate ?? ""))
      update.titleTemplate = draft.titleTemplate || null;
  }
  if (draft.type === "agent") {
    if ((draft.reason ?? "") !== (e.reason ?? ""))
      update.reason = draft.reason ?? "";
  }
  if (draft.type === "parallel" && draft.policy) update.policy = draft.policy;
  if (
    (draft.type === "timeout" || draft.type === "cooldown") &&
    draft.seconds !== undefined
  )
    update.seconds = draft.seconds;
  if (draft.type === "retry" && draft.count !== undefined)
    update.count = draft.count;
  if (draft.type === "stop" && draft.target) update.target = draft.target;
  if (draft.type === "inject") {
    if (JSON.stringify(draft.providers) !== JSON.stringify(e.providers))
      update.providers = draft.providers ?? null;
    if (JSON.stringify(draft.memory) !== JSON.stringify(e.memory))
      update.memory = draft.memory ?? null;
  }
  if (draft.type === "skill" && !draft.builtin && draft.skillId) {
    update.skillId = draft.skillId;
    update.version = draft.version;
  }
  if (["skill", "agent"].includes(draft.type)) {
    if ((draft.output ?? "") !== (e.output ?? ""))
      update.output = draft.output || null;
  }
  if (draft.type === "condition") {
    update.path = draft.path;
    update.comparison = draft.op;
    if (draft.ref !== undefined) update.ref = draft.ref || null;
    else if (draft.value !== undefined) update.value = draft.value;
    else if (e.ref) update.ref = null;
  }
  return update;
}

function isNodeReady(node: Node) {
  if (node.type === "skill" && !node.builtin && !node.skillId) return false;
  if (["remind", "message"].includes(node.type) && !node.template?.trim())
    return false;
  if (
    node.type === "inject" &&
    !node.providers?.length &&
    !node.memory?.length &&
    !node.template?.trim()
  )
    return false;
  return true;
}

export function TreeEntryForm({
  editor,
  item,
  extraConfig,
  childrenSection,
}: {
  editor: TreeEditor;
  item: TreeItem;
  extraConfig?: ReactNode;
  childrenSection?: ReactNode;
}) {
  const entry = item.entry!;
  const { rawPhase, phase, on } = entryPhase(editor, item);
  const [title, setTitle] = useState(entry.title ?? "");
  const [when, setWhen] = useState<Guard | undefined>(entry.when);
  const [draft, setDraft] = useState<Node>(() => initialDraft(item));
  const initial = initialDraft(item);
  const dirty =
    title.trim() !== (entry.title ?? "") ||
    JSON.stringify(when) !== JSON.stringify(entry.when) ||
    JSON.stringify(draft) !== JSON.stringify(initial);
  const patch = (fields: Record<string, unknown>) =>
    setDraft((prev) => ({ ...prev, ...fields }));
  const canChangeType =
    !entry.mount &&
    !entry.lockedPosition &&
    !entry.builtin &&
    rawPhase !== "approval";
  const parent = item.parent ? editor.model.byId.get(item.parent) : undefined;
  const canRemove =
    !entry.mount &&
    !entry.lockedPosition &&
    (!!parent?.group || (parent?.children?.length ?? 0) > 1);
  const showAgent =
    draft.type === "agent" ||
    (!!entry.builtin && ["quiet_review", "dreaming"].includes(entry.builtin));
  const showContent =
    !entry.mount &&
    rawPhase !== "approval" &&
    draft.type !== "selector" &&
    draft.type !== "sequence";
  const hasStructureTab = canChangeType || !entry.lockedPosition || canRemove;
  const ready = isNodeReady(draft);

  function reset() {
    setTitle(entry.title ?? "");
    setWhen(entry.when);
    setDraft(initialDraft(item));
  }

  async function removeEntry() {
    if (
      !(await confirmChoice("此节点及其子节点将一起移除。", {
        title: `删除节点「${item.title}」？`,
        accept: "确认删除",
        destructive: true,
      }))
    )
      return;
    await editor.policy({ op: "remove" });
  }

  const resources = {
    schedules: editor.data.schedules,
    projects: editor.data.projects,
  };
  const configBody = (
    <div className="bt-tab-stack">
      <TriggerConditions editor={editor} value={when} change={setWhen} />
      {showAgent && (
        <section className="bt-section">
          <h3>执行助手</h3>
          <AgentField
            title={`执行助手 · ${item.title}`}
            trigger={on ?? ""}
            value={entry.agent}
            model={entry.model}
            effort={entry.effort}
            change={editor.agent}
          />
        </section>
      )}
      {showContent && (
        <section className="bt-section">
          <h3>执行内容</h3>
          {draft.type === "skill" && entry.builtin ? (
            <p className="bt-inline-note">
              内置能力 ·{" "}
              {builtinSkillNames[entry.builtin as BuiltinSkill] ??
                entry.builtin}
            </p>
          ) : (
            <>
              <TreeInjectFields
                scope={LIFE_CHAT}
                cursor={editor.data.cursor}
                node={draft}
                patch={patch}
              />
              <NodeFields
                node={draft}
                phase={phase}
                trigger={on ?? ""}
                skills={availableSkills(editor.data.skills)}
                resources={resources}
                patch={patch}
                hideAgent
              />
            </>
          )}
        </section>
      )}
      {extraConfig}
      {childrenSection}
    </div>
  );

  const structureBody = (
    <div className="bt-tab-stack">
      {canChangeType && (
        <section className="bt-section bt-section-first">
          <h3>基本信息</h3>
          <Label>
            节点名称
            <Input
              value={title}
              maxLength={120}
              placeholder={item.title}
              onValueChange={setTitle}
            />
          </Label>
          <Label>
            节点类型
            <NativeSelect
              value={draft.type}
              onChange={async (event) => {
                const next = event.target.value;
                if (
                  item.children?.length &&
                  !branches.includes(next) &&
                  !modifiers.includes(next) &&
                  !(await confirmChoice("替换后将移除全部子节点。", {
                    accept: "替换",
                  }))
                )
                  return;
                const created = createNode(next, phase, undefined, on);
                delete created.children;
                setDraft(created);
              }}
            >
              {options(nodeTypes(phase))}
            </NativeSelect>
          </Label>
        </section>
      )}
      {!entry.lockedPosition && <TreePolicy item={item} editor={editor} />}
      {canRemove && (
        <section className="bt-section bt-danger-zone">
          <h3>移除节点</h3>
          <p>删除后该节点及其子节点将从行为树中移除，可在版本历史中查看记录。</p>
          <Button
            size="sm"
            variant="outline"
            className="bt-danger-btn"
            onClick={removeEntry}
          >
            <Trash2 size={14} aria-hidden="true" />
            删除节点
          </Button>
        </section>
      )}
    </div>
  );

  return (
    <form
      className="bt-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && ready)
          void editor.policy(buildUpdate(item, title, when, draft));
      }}
    >
      {hasStructureTab ? (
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
            {configBody}
          </TabsPanel>
          <TabsPanel value="structure" className="bt-tab-panel">
            {structureBody}
          </TabsPanel>
        </Tabs>
      ) : (
        configBody
      )}
      {dirty && (
        <div className="bt-save-bar" data-suo-slot="tree-save">
          <span className="bt-dirty-hint">有未保存的更改</span>
          <div className="bt-actions">
            <Button size="sm" variant="ghost" onClick={reset}>
              还原
            </Button>
            <Button size="sm" type="submit" disabled={!ready}>
              保存修改
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}

export function TreeAddEntryForm({
  editor,
  parent,
}: {
  editor: TreeEditor;
  parent: TreeItem;
}) {
  const { phase, on } = entryPhase(editor, parent);
  const [title, setTitle] = useState("");
  const [node, setNode] = useState<Node>(() =>
    createNode(actionsFor[phase][0], phase, undefined, on),
  );
  const patch = (fields: Record<string, unknown>) =>
    setNode((prev) => ({ ...prev, ...fields }));
  const ready = isNodeReady(node);
  const resources = {
    schedules: editor.data.schedules,
    projects: editor.data.projects,
  };

  return (
    <form
      className="bt-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready)
          void editor.policy({
            op: "add",
            title: title.trim() || undefined,
            node,
          });
      }}
    >
      <section className="bt-section bt-section-first">
        <h3>节点设置</h3>
        <Label>
          名称
          <Input
            autoFocus
            value={title}
            maxLength={120}
            placeholder={nodeKinds[node.type].name}
            onValueChange={setTitle}
          />
        </Label>
        <Label>
          节点类型
          <NativeSelect
            value={node.type}
            onChange={(event) =>
              setNode(createNode(event.target.value, phase, undefined, on))
            }
          >
            {options(nodeTypes(phase))}
          </NativeSelect>
        </Label>
      </section>
      <TriggerConditions
        editor={editor}
        value={node.when}
        change={(when) => patch({ when })}
      />
      <section className="bt-section">
        <h3>执行内容</h3>
        <TreeInjectFields
          scope={LIFE_CHAT}
          cursor={editor.data.cursor}
          node={node}
          patch={patch}
        />
        <NodeFields
          node={node}
          phase={phase}
          trigger={on ?? ""}
          skills={availableSkills(editor.data.skills)}
          resources={resources}
          patch={patch}
        />
      </section>
      <div className="bt-save-bar" data-suo-slot="tree-save">
        <Button size="sm" variant="ghost" onClick={editor.cancelAddEntry}>
          取消
        </Button>
        <Button size="sm" type="submit" disabled={!ready}>
          创建节点
        </Button>
      </div>
    </form>
  );
}
