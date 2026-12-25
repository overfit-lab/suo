import { useState } from "react";
import { LockKeyhole, Plus } from "lucide-react";
import {
  isLearningNodeId,
  thresholdFields,
  thresholdsByNode,
  type Limits,
  type Threshold,
} from "../../../../packages/contracts/learning";
import { isBuiltinSkillId } from "../../../../packages/contracts/tree.ts";
import {
  builtinSkillNames,
  providerNames,
  thresholdNames,
} from "./treeNames";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { TreeAddEntryForm, TreeEntryForm } from "./TreeEntryForm";
import { TreeNodeForm } from "./TreeNodeForm";
import { TriggerConditions } from "./TreeConditionEditor";
import { nodeKinds } from "./treeKinds";
import { TreeNodeIcon } from "./TreeSymbols";
import { activityText } from "./treeActivity";
import { acceptsChildren, isHardNode, type TreeItem } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";

function LearningLimitsSection({
  fields,
  limits,
  onSave,
}: {
  fields: readonly Threshold[];
  limits: Limits;
  onSave: (next: Record<string, number>) => Promise<unknown>;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((key) => [key, String(limits[key])])),
  );
  const dirty = fields.some((key) => Number(values[key]) !== limits[key]);
  const valid = fields.every((key) => {
    const n = Number(values[key]);
    const { min, max } = thresholdFields[key];
    return Number.isFinite(n) && n >= min && n <= max;
  });

  function save() {
    if (!valid) return;
    const next = { ...limits };
    for (const key of fields) next[key] = Number(values[key]);
    void onSave(next);
  }

  return (
    <section className="bt-section" data-suo-slot="learning-limits">
      <div className="bt-heading">
        <h3>触发门槛</h3>
        {dirty && (
          <Button
            size="xs"
            variant="outline"
            disabled={!valid}
            onClick={save}
          >
            保存条件
          </Button>
        )}
      </div>
      <div className="bt-limit-list">
        {fields.map((key) => {
          const { min, max } = thresholdFields[key];
          return (
            <Label key={key} className="bt-limit-row">
              <span>{thresholdNames[key]}</span>
              <Input
                type="number"
                name={key}
                min={min}
                max={max}
                required
                value={values[key] ?? ""}
                onValueChange={(nextValue) =>
                  setValues((prev) => ({ ...prev, [key]: nextValue }))
                }
              />
            </Label>
          );
        })}
      </div>
    </section>
  );
}

export function TreeInspector({
  editor,
  item,
  add,
}: {
  editor: TreeEditor;
  item: TreeItem;
  add: (node: TreeItem) => void;
}) {
  const { entry, draft } = item;
  const addingChild = editor.addingEntry === item.id;
  const hard = isHardNode(item);
  const type = editor.node?.type ?? item.type;
  const kind = nodeKinds[type].name;
  const stage =
    entry?.builtin && isLearningNodeId(entry.builtin)
      ? entry.builtin
      : undefined;
  const fields = stage ? (thresholdsByNode[stage] ?? []) : [];
  const creating = editor.edit?.creating || addingChild;
  const switchable = (entry && !hard) || (draft && !item.path?.length);

  const limitsSection =
    fields.length > 0 ? (
      <LearningLimitsSection
        key={`${item.id}-${JSON.stringify(editor.limits)}`}
        fields={fields}
        limits={editor.limits}
        onSave={editor.saveLimits}
      />
    ) : null;

  const childrenSection =
    !editor.edit &&
    !addingChild &&
    (acceptsChildren(item) || !!item.children?.length) ? (
      <section className="bt-section" data-suo-slot="tree-children">
        <div className="bt-heading">
          <h3>
            子节点 <span>{item.children?.length ?? 0}</span>
          </h3>
          {acceptsChildren(item) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                entry && !item.group
                  ? editor.startAddEntry(item.id)
                  : add(item)
              }
            >
              <Plus size={13} aria-hidden="true" />
              添加子节点
            </Button>
          )}
        </div>
        <div className="bt-children-list">
          {item.children?.map((child) => (
            <Button
              key={child.id}
              size="sm"
              variant="ghost"
              data-suo-slot="tree-child"
              data-suo-tree-tone={nodeKinds[child.type].tone}
              aria-description={nodeKinds[child.type].name}
              onClick={() => editor.select(child)}
            >
              <TreeNodeIcon type={child.type} size={15} />
              <span className="truncate">
                {child.title}
                {child.type === "condition" && ` · ${child.detail}`}
              </span>
              {child.enabled === false && <small>停用</small>}
              {child.order && <small>{child.order}</small>}
            </Button>
          ))}
        </div>
      </section>
    ) : null;

  return (
    <fieldset className="bt-form bt-inspector" disabled={editor.busy}>
      <div
        data-suo-slot="tree-identity"
        data-suo-tree-tone={nodeKinds[type].tone}
        role="group"
        aria-label="节点概览"
      >
        <TreeNodeIcon type={type} size={20} />
        <div className="bt-identity-text">
          <h2>{creating ? "新建行为树节点" : item.title}</h2>
          <div data-suo-slot="tree-meta">
            {(creating || kind !== item.title) && <span>{kind}</span>}
            {!creating && (
              <span>
                {item.subtree
                  ? `${item.subtree.total} 个节点 · ${item.subtree.uses} 次触发`
                  : activityText(item.stats, item.type === "condition")}
              </span>
            )}
          </div>
        </div>
        {!creating &&
          (switchable ? (
            <Switch
              aria-label={item.title}
              checked={draft?.enabled ?? item.enabled}
              disabled={!!editor.edit}
              onCheckedChange={editor.toggle}
            />
          ) : (
            hard && (
              <span className="bt-lock-badge" title="固定节点">
                <LockKeyhole size={14} aria-label="固定节点" />
              </span>
            )
          ))}
      </div>

      {!addingChild && !creating && entry && item.detail && (
        <p className="bt-identity-desc">{item.detail}</p>
      )}

      {addingChild && <TreeAddEntryForm editor={editor} parent={item} />}

      {!addingChild && entry && hard && (
        <>
          <TriggerConditions editor={editor} value={entry.when} />
          {(entry.providers?.length || entry.builtin) && (
            <section className="bt-section">
              <h3>执行内容</h3>
              {entry.providers?.length && (
                <p>
                  资料来源：
                  {entry.providers
                    .map((id) => providerNames[id] ?? id)
                    .join("、")}
                </p>
              )}
              {entry.builtin && (
                <p>
                  内置能力：
                  {isBuiltinSkillId(entry.builtin)
                    ? builtinSkillNames[entry.builtin]
                    : entry.builtin}
                </p>
              )}
            </section>
          )}
          {childrenSection}
        </>
      )}

      {!addingChild && entry && !hard && (
        <TreeEntryForm
          key={`${item.id}-${editor.revision}`}
          editor={editor}
          item={item}
          extraConfig={limitsSection}
          childrenSection={childrenSection}
        />
      )}

      {draft && (
        <TreeNodeForm editor={editor} childrenSection={childrenSection} />
      )}
    </fieldset>
  );
}
