import { useState, type ReactNode } from "react";
import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { Guard } from "../../../packages/contracts/tree";
import { IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { conditionLines, type ConditionResources } from "./treeConditions";
import { ConditionLeafEditor } from "./TreeConditionLeaf";
import { ancestors } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";

const simple = (): Guard => ({ path: "quiet", op: "eq", value: false });

function GuardNode({
  value,
  resources,
  change,
  depth = 0,
}: {
  value: Guard;
  resources?: ConditionResources;
  change: (next?: Guard) => void;
  depth?: number;
}) {
  const mode =
    "all" in value
      ? "all"
      : "any" in value
        ? "any"
        : "not" in value
          ? "not"
          : "single";
  const children = "all" in value ? value.all : "any" in value ? value.any : [];

  function switchMode(next: string) {
    const first = children[0] ?? ("not" in value ? value.not : value);
    const list = children.length ? children : [first];
    if (next === "all") change({ all: list });
    else if (next === "any") change({ any: list });
    else if (next === "not") change({ not: first });
    else change(first);
  }

  function combine(next: Guard[]) {
    change(
      next.length
        ? mode === "all"
          ? { all: next }
          : { any: next }
        : undefined,
    );
  }

  return (
    <div
      className="bt-cond-group"
      data-depth={depth}
      data-suo-slot="tree-guard"
    >
      <div className="bt-cond-bar">
        <SegmentedControl
          className="bt-segmented bt-segmented-compact"
          aria-label="组合方式"
          value={mode}
          onValueChange={(next) => {
            if (next) switchMode(next);
          }}
        >
          <SegmentedControlIndicator className="bt-segmented-indicator" />
          <SegmentedControlItem value="single" className="bt-segmented-item">
            单个
          </SegmentedControlItem>
          <SegmentedControlItem value="all" className="bt-segmented-item">
            全部
          </SegmentedControlItem>
          <SegmentedControlItem value="any" className="bt-segmented-item">
            任一
          </SegmentedControlItem>
          <SegmentedControlItem value="not" className="bt-segmented-item">
            取反
          </SegmentedControlItem>
        </SegmentedControl>
        {mode !== "single" && (
          <IconButton
            size="icon-xs"
            label="移除条件组"
            onClick={() => change(undefined)}
          >
            <Trash2 size={13} />
          </IconButton>
        )}
      </div>

      {"path" in value ? (
        <ConditionLeafEditor
          value={value}
          resources={resources}
          change={(next) => change(next)}
          onRemove={() => change(undefined)}
        />
      ) : "not" in value ? (
        <GuardNode
          value={value.not}
          resources={resources}
          change={(child) => change(child ? { not: child } : undefined)}
          depth={depth + 1}
        />
      ) : (
        <div className="bt-cond-list">
          {children.map((child, index) => (
            <GuardNode
              key={index}
              value={child}
              resources={resources}
              depth={depth + 1}
              change={(next) =>
                combine(
                  next
                    ? children.with(index, next)
                    : children.filter((_, i) => i !== index),
                )
              }
            />
          ))}
          <Button
            size="xs"
            variant="ghost"
            className="bt-cond-add"
            onClick={() => combine([...children, simple()])}
          >
            <Plus size={13} aria-hidden="true" />
            添加条件
          </Button>
        </div>
      )}
    </div>
  );
}

export function TriggerConditions({
  editor,
  value,
  change,
  children,
}: {
  editor: TreeEditor;
  value?: Guard;
  change?: (when?: Guard) => void;
  children?: ReactNode;
}) {
  const [expanded, setEditing] = useState(false);
  const editing = expanded && !!value;
  const path = Array.from(ancestors(editor.model, editor.active), (id) =>
    editor.model.byId.get(id)!,
  );
  const resources: ConditionResources = {
    schedules: editor.schedules,
    projects: editor.data.projects,
    conversations: editor.data.conversations,
  };
  const lines = conditionLines(path, editor.limits, value, resources);
  const visible = children ? lines.slice(1) : lines;

  return (
    <section className="bt-section" aria-label="触发条件">
      <div className="bt-heading">
        <h3>触发条件</h3>
        {change && (
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={editing}
            onClick={() => {
              if (!editing && !value) change(simple());
              setEditing(!editing);
            }}
          >
            {editing ? (
              <>
                <Check size={13} aria-hidden="true" />
                完成
              </>
            ) : value ? (
              <>
                <Pencil size={12} aria-hidden="true" />
                编辑
              </>
            ) : (
              <>
                <Plus size={13} aria-hidden="true" />
                添加条件
              </>
            )}
          </Button>
        )}
      </div>
      {children}
      {visible.length > 0 && (
        <dl className="bt-summary-list" data-suo-slot="tree-conditions">
          {visible.map(({ label, text }, i) => (
            <div key={`${label}-${i}`} className="bt-summary-row">
              <dt>{label}</dt>
              <dd>
                {Array.isArray(text) ? (
                  <ul>
                    {text.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                ) : (
                  text
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {editing && change && value && (
        <GuardNode
          value={value}
          resources={resources}
          change={(next) => {
            change(next);
            if (!next) setEditing(false);
          }}
        />
      )}
    </section>
  );
}
