import { useState } from "react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { action, flash, type Item } from "../api/api";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { Reply } from "../chat/Reply";
import { memoryLabels } from "../tree/treeNames";

const maxChars = 2000;

export function MemoryEditor({
  chat,
  row,
  onCancel,
  onSaved,
}: {
  chat: Item;
  row?: Item;
  onCancel: () => void;
  onSaved: (saved?: Item) => void;
}) {
  const isEdit = !!row;
  const [name, setName] = useState(row?.name ?? "");
  const [scope, setScope] = useState(row?.scope ?? "private");
  const [body, setBody] = useState(row?.title ?? "");
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [busy, setBusy] = useState(false);

  const length = Array.from(body.trim()).length;
  const overLimit = length > maxChars;
  const canSave = length > 0 && !overLimit && !busy;

  async function save() {
    if (!canSave) return;
    setBusy(true);
    try {
      const trimmedBody = body.trim();
      const trimmedName = name.trim();
      if (!isEdit) {
        const created = (await action(chat.id, "memory.add", {
          title: trimmedBody,
          key: trimmedName || undefined,
          scope,
        })) as Item | undefined;
        flash("已保存记忆");
        onSaved(created);
        return;
      }

      let current = row;
      const scopeChanged = scope !== row.scope;
      if (row.name && !trimmedName) {
        flash("已有名称的记忆请填写名称");
        return;
      }
      const nameChanged = !!trimmedName && trimmedName !== (row.name ?? "");
      if (scopeChanged || nameChanged) {
        current = (await action(chat.id, "memory.move", {
          id: current.id,
          expectedRevision: current.revision,
          scope,
          ...(nameChanged ? { key: trimmedName } : {}),
        })) as Item;
      }
      if (trimmedBody !== row.title) {
        current = (await action(chat.id, "memory.update", {
          id: current.id,
          expectedRevision: current.revision,
          title: trimmedBody,
        })) as Item;
      }
      flash("已保存修改");
      onSaved(current);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="memory-editor create-item"
      data-suo-slot="memory-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="memory-editor-head">
        <h2>{isEdit ? "编辑记忆" : "新建记忆"}</h2>
        <SegmentedControl
          className="memory-mode-switch"
          aria-label="编辑模式"
          value={tab}
          onValueChange={(next) => {
            if (next === "write" || next === "preview") setTab(next);
          }}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="write">编辑</SegmentedControlItem>
          <SegmentedControlItem value="preview">预览</SegmentedControlItem>
        </SegmentedControl>
      </header>

      <div className="memory-editor-fields">
        <Input
          name="key"
          aria-label="记忆名称"
          maxLength={160}
          placeholder="选填，方便以后查找"
          value={name}
          disabled={busy}
          onValueChange={setName}
        />
        <NativeSelect
          aria-label="记忆使用范围"
          name="scope"
          value={scope}
          disabled={busy}
          onChange={(event) => setScope(event.currentTarget.value)}
        >
          {Object.entries(memoryLabels).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      {tab === "write" ? (
        <Textarea
          autoFocus
          required
          name="title"
          className="memory-textarea"
          aria-label="记忆内容"
          placeholder="添加记忆"
          value={body}
          disabled={busy}
          onValueChange={setBody}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void save();
            }
          }}
        />
      ) : (
        <div className="memory-preview" data-suo-slot="memory-preview">
          {body.trim() ? (
            <Reply text={body} />
          ) : (
            <p className="memory-preview-empty">暂无可预览的内容</p>
          )}
        </div>
      )}

      <footer className="memory-editor-foot">
        <small className={overLimit ? "memory-count is-over" : "memory-count"}>
          {length} / {maxChars} 字 · 支持 Markdown，Ctrl/⌘ + Enter 保存
        </small>
        <div className="memory-editor-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button type="submit" disabled={!canSave}>
            {isEdit ? "保存" : "添加"}
          </Button>
        </div>
      </footer>
    </form>
  );
}
