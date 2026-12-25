import { Trash2, X } from "lucide-react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  comparisonIds,
  isComparisonId,
  type Comparison,
  type Guard,
} from "../../../../packages/contracts/tree";
import { factKind } from "../../../../packages/contracts/facts";
import { IconButton } from "../components/Actions";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "../components/ui/native-select";
import {
  defaultFieldValue,
  defaultOpForField,
  fieldGroups,
  fieldOptions,
  fields,
  formatOptionValue,
  type ConditionResources,
} from "./treeConditions";
import { comparisonNames } from "./treeNames";

export type AtomicGuard = Extract<Guard, { path: string }>;

function FieldSelectOptions({ includeCustom }: { includeCustom?: boolean }) {
  return (
    <>
      {fieldGroups.map((group) => (
        <NativeSelectOptGroup key={group.label} label={group.label}>
          {group.keys.map((key) => (
            <NativeSelectOption key={key} value={key}>
              {fields[key]}
            </NativeSelectOption>
          ))}
        </NativeSelectOptGroup>
      ))}
      {includeCustom && (
        <NativeSelectOption value="">自定义字段…</NativeSelectOption>
      )}
    </>
  );
}

function emptyResourceHint(path: string) {
  if (path === "event.scheduleId")
    return "暂无可选日程，请先在「日程」页面创建。";
  if (path === "event.projectId" || path === "conversation.projectId")
    return "暂无可选项目，请先在「项目」页面创建。";
  return "暂无可选项";
}

function ConditionValueInput({
  value,
  resources,
  patch,
  size = "sm",
}: {
  value: AtomicGuard;
  resources?: ConditionResources;
  patch: (updates: Partial<AtomicGuard>) => void;
  size?: "sm" | "default";
}) {
  const kind = factKind(value.path);
  const choiceOptions = fieldOptions(value.path, resources);
  const canPickChoice =
    choiceOptions !== undefined &&
    (value.op === "eq" || value.op === "ne" || value.op === "in");

  if (value.ref) {
    return (
      <div className="bt-cond-value-row">
        <NativeSelect
          size={size}
          aria-label="对比字段"
          value={Object.hasOwn(fields, value.ref) ? value.ref : ""}
          onChange={(event) => patch({ ref: event.target.value })}
        >
          {!Object.hasOwn(fields, value.ref) && (
            <NativeSelectOption value="">{value.ref}</NativeSelectOption>
          )}
          <FieldSelectOptions />
        </NativeSelect>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            patch({
              ref: undefined,
              value: defaultFieldValue(value.path, resources),
            })
          }
        >
          固定值
        </Button>
      </div>
    );
  }

  if (value.op === "in") {
    const selected = Array.isArray(value.value)
      ? value.value.map(String).filter(Boolean)
      : [];
    if (choiceOptions !== undefined) {
      const remaining = choiceOptions.filter(
        (opt) => !selected.includes(opt.value),
      );
      return (
        <div className="bt-cond-multi">
          {selected.length > 0 && (
            <div className="bt-cond-chips">
              {selected.map((id) => (
                <span key={id} className="bt-cond-chip">
                  <span className="truncate">
                    {formatOptionValue(id, value.path, resources)}
                  </span>
                  <button
                    type="button"
                    className="bt-cond-chip-remove"
                    aria-label={`移除 ${formatOptionValue(id, value.path, resources)}`}
                    onClick={() =>
                      patch({ value: selected.filter((item) => item !== id) })
                    }
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {remaining.length > 0 ? (
            <NativeSelect
              size={size}
              aria-label="添加备选值"
              value=""
              onChange={(event) => {
                const picked = event.target.value;
                if (picked) patch({ value: [...selected, picked] });
              }}
            >
              <NativeSelectOption value="">添加选项…</NativeSelectOption>
              {remaining.map((opt) => (
                <NativeSelectOption key={opt.value} value={opt.value}>
                  {opt.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            choiceOptions.length === 0 && (
              <p className="bt-cond-hint">{emptyResourceHint(value.path)}</p>
            )
          )}
        </div>
      );
    }
    return (
      <Input
        aria-label="备选值"
        placeholder="多个值用逗号分隔"
        value={selected.join(", ")}
        onValueChange={(raw) =>
          patch({
            value: raw
              .split(/[,，]/)
              .map((s) => s.trim())
              .filter(Boolean),
          })
        }
      />
    );
  }

  if (canPickChoice && choiceOptions !== undefined) {
    const current = value.value === undefined ? "" : String(value.value);
    const hasCurrent =
      !current || choiceOptions.some((opt) => opt.value === current);
    return (
      <div className="bt-cond-multi">
        <NativeSelect
          size={size}
          aria-label="比较值"
          value={current}
          onChange={(event) => patch({ value: event.target.value })}
        >
          {!current && (
            <NativeSelectOption value="">
              {choiceOptions.length ? "请选择…" : "暂无可选项"}
            </NativeSelectOption>
          )}
          {!hasCurrent && (
            <NativeSelectOption value={current}>
              {formatOptionValue(current, value.path, resources)}
            </NativeSelectOption>
          )}
          {choiceOptions.map((opt) => (
            <NativeSelectOption key={opt.value} value={opt.value}>
              {opt.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {choiceOptions.length === 0 && (
          <p className="bt-cond-hint">{emptyResourceHint(value.path)}</p>
        )}
      </div>
    );
  }

  if (kind === "boolean" || typeof value.value === "boolean") {
    return (
      <SegmentedControl
        className="bt-segmented bt-segmented-compact"
        aria-label="条件值"
        value={value.value ? "true" : "false"}
        onValueChange={(next) => {
          if (next) patch({ value: next === "true" });
        }}
      >
        <SegmentedControlIndicator className="bt-segmented-indicator" />
        <SegmentedControlItem value="true" className="bt-segmented-item">
          是
        </SegmentedControlItem>
        <SegmentedControlItem value="false" className="bt-segmented-item">
          否
        </SegmentedControlItem>
      </SegmentedControl>
    );
  }

  const isNumber = kind === "number" || typeof value.value === "number";
  return (
    <div className="bt-cond-value-row">
      <Input
        aria-label="比较值"
        type={isNumber ? "number" : "text"}
        placeholder={isNumber ? "输入数值" : "输入比较值"}
        value={value.value === undefined ? "" : String(value.value)}
        onValueChange={(raw) =>
          patch({
            ref: undefined,
            value: isNumber && raw !== "" ? Number(raw) : raw,
          })
        }
      />
      {(isNumber || !Object.hasOwn(fields, value.path)) && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            patch({
              ref: value.path.startsWith("learning.")
                ? "limits.turns"
                : "hour",
              value: undefined,
            })
          }
        >
          对比字段
        </Button>
      )}
    </div>
  );
}

export function ConditionLeafEditor({
  value,
  resources,
  change,
  onRemove,
  standalone = false,
}: {
  value: AtomicGuard;
  resources?: ConditionResources;
  change: (next: AtomicGuard) => void;
  onRemove?: () => void;
  standalone?: boolean;
}) {
  const known = Object.hasOwn(fields, value.path);
  const patch = (updates: Partial<AtomicGuard>) =>
    change({ ...value, ...updates });

  function changePath(nextPath: string) {
    const nextOp = nextPath ? defaultOpForField(nextPath, value.op) : value.op;
    patch({
      ref: undefined,
      path: nextPath,
      op: nextOp,
      value:
        nextOp === "in"
          ? []
          : nextOp === "exists"
            ? undefined
            : defaultFieldValue(nextPath, resources),
    });
  }

  function changeOp(nextOp: Comparison) {
    let nextValue = value.value;
    if (nextOp === "in") {
      nextValue = Array.isArray(value.value)
        ? value.value
        : value.value !== undefined && value.value !== ""
          ? [String(value.value)]
          : [];
    } else if (nextOp === "exists") {
      nextValue = undefined;
    } else if (Array.isArray(value.value)) {
      nextValue = value.value[0] ?? defaultFieldValue(value.path, resources);
    } else if (value.value === undefined && !value.ref) {
      nextValue = defaultFieldValue(value.path, resources);
    }
    patch({
      ref: nextOp === "in" || nextOp === "exists" ? undefined : value.ref,
      op: nextOp,
      value: nextValue,
    });
  }

  if (standalone) {
    return (
      <>
        <Label>
          判断字段
          <NativeSelect
            value={known ? value.path : ""}
            onChange={(event) => changePath(event.target.value)}
          >
            <FieldSelectOptions includeCustom />
          </NativeSelect>
        </Label>
        {!known && (
          <Input
            aria-label="字段路径"
            placeholder="如 event.scheduleId 或 chat.shared"
            value={value.path}
            onValueChange={(path) => patch({ path })}
          />
        )}
        <Label>
          判断方式
          <NativeSelect
            value={value.op}
            onChange={(event) => {
              if (isComparisonId(event.target.value))
                changeOp(event.target.value);
            }}
          >
            {comparisonIds.map((id) => (
              <NativeSelectOption key={id} value={id}>
                {comparisonNames[id]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Label>
        {value.op !== "exists" && (
          <div className="bt-cond-standalone-value">
            <span className="bt-cond-label">
              {value.ref
                ? "对比字段"
                : value.op === "in"
                  ? "备选值"
                  : "比较值"}
            </span>
            <ConditionValueInput
              value={value}
              resources={resources}
              patch={patch}
              size="default"
            />
          </div>
        )}
      </>
    );
  }

  return (
    <div className="bt-cond-leaf" data-suo-slot="tree-cond-leaf">
      <div className="bt-cond-top">
        <NativeSelect
          size="sm"
          aria-label="判断字段"
          value={known ? value.path : ""}
          onChange={(event) => changePath(event.target.value)}
        >
          <FieldSelectOptions includeCustom />
        </NativeSelect>
        <NativeSelect
          size="sm"
          aria-label="判断方式"
          value={value.op}
          onChange={(event) => {
            if (isComparisonId(event.target.value))
              changeOp(event.target.value);
          }}
        >
          {comparisonIds.map((id) => (
            <NativeSelectOption key={id} value={id}>
              {comparisonNames[id]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {onRemove && (
          <IconButton size="icon-xs" label="移除条件" onClick={onRemove}>
            <Trash2 size={13} />
          </IconButton>
        )}
      </div>
      {!known && (
        <Input
          aria-label="字段路径"
          placeholder="如 event.scheduleId 或 chat.shared"
          value={value.path}
          onValueChange={(path) => patch({ path })}
        />
      )}
      {value.op !== "exists" && (
        <div className="bt-cond-value">
          <ConditionValueInput
            value={value}
            resources={resources}
            patch={patch}
          />
        </div>
      )}
    </div>
  );
}
