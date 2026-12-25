import { isModelStage } from "../../../../packages/contracts/learning.ts";
import { useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import {
  actionsFor,
  isPhaseId,
  type Phase,
} from "../../../../packages/contracts/behavior.ts";
import { isBuiltinSkillId } from "../../../../packages/contracts/tree.ts";
import {
  isNodeType,
  nodeSpecs,
} from "../../../../packages/contracts/nodes.ts";
import type { Node } from "../../../../packages/behavior/index.ts";
import { AgentField } from "../shared/AgentField";
import { confirmChoice } from "../components/Decision";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { NativeSelect } from "../components/ui/native-select";
import { triggerOf } from "./treeConditions";
import { LIFE_CONVERSATION } from "./treeDraft";
import { nodeKinds } from "./treeKinds";
import { ancestors, type TreeItem } from "./treeModel";
import { builtinSkillNames } from "./treeNames";
import { TreeInjectFields } from "./TreeInjectFields";
import { NodeFields, nodeTypes, options } from "./TreeNodes";
import { TreePolicy } from "./TreePolicy";
import { TriggerConditions } from "./TreeConditionEditor";
import type { TreeEditor } from "./useTreeEditor";
import {
  createNode,
  nodeDraftFromEntry,
  nodeIssues,
  nodeUpdate,
} from "./treeNodeModel.ts";

function entryPhase(editor: TreeEditor, item: TreeItem) {
  const path = Array.from(ancestors(editor.model, item.id), (id) =>
    editor.model.byId.get(id)!,
  );
  const { phase, on } = triggerOf(path);
  const resolvedPhase: Phase = phase && isPhaseId(phase) ? phase : "event";
  return {
    rawPhase: phase ?? "event",
    phase: resolvedPhase,
    on,
  };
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
  const [when, setWhen] = useState(entry.when);
  const [draft, setDraft] = useState<Node>(() =>
    nodeDraftFromEntry(entry),
  );
  const initial = nodeDraftFromEntry(entry);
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
    isModelStage(entry.builtin);
  const showContent =
    !entry.mount &&
    rawPhase !== "approval" &&
    draft.type !== "selector" &&
    draft.type !== "sequence";
  const hasStructureTab = canChangeType || !entry.lockedPosition || canRemove;
  const ready =
    nodeIssues(draft, {
      phase: rawPhase,
      trigger: on,
      requireChildren: false,
    }).length === 0;

  function reset() {
    setTitle(entry.title ?? "");
    setWhen(entry.when);
    setDraft(nodeDraftFromEntry(entry));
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

  const resources = editor.resources;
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
              {isBuiltinSkillId(entry.builtin)
                ? builtinSkillNames[entry.builtin]
                : entry.builtin}
            </p>
          ) : (
            <>
              <TreeInjectFields
                scope={LIFE_CONVERSATION}
                node={draft}
                patch={patch}
              />
              <NodeFields
                node={draft}
                phase={phase}
                trigger={on ?? ""}
                skills={editor.skills}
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
                const nextSpec = isNodeType(next) ? nodeSpecs[next] : undefined;
                if (
                  item.children?.length &&
                  nextSpec?.childKind === "none" &&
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
          void editor.policy(nodeUpdate(entry, draft, title, when));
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
  const ready = nodeIssues(node, { phase, trigger: on }).length === 0;
  const resources = editor.resources;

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
          scope={LIFE_CONVERSATION}
          node={node}
          patch={patch}
        />
        <NodeFields
          node={node}
          phase={phase}
          trigger={on ?? ""}
          skills={editor.skills}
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
