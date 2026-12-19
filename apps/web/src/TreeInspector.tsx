import { Plus, Trash2, LockKeyhole } from "lucide-react";
import { actionsFor, parentsFor } from "../../../packages/contracts/behavior";
import { AgentField } from "./AgentField";
import { useMemoryCatalog } from "./MemoryList";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Switch } from "./components/ui/switch";
import { confirmChoice } from "./components/Decision";
import { ScopeField, TriggerField } from "./BranchFields";
import {
  branches,
  createNode,
  kinds,
  modifiers,
  nodeTypes,
  NodeFields,
  options,
} from "./TreeNodes";
import { availableSkills, triggerDefaults, type Draft } from "./treeDraft";
import { activityText } from "./treeActivity";
import { acceptsChildren, ancestors, type TreeItem } from "./treeModel";
import type { TreeEditor } from "./useTreeEditor";

function NodeForm({ editor }: { editor: TreeEditor }) {
  const {
    current,
    node,
    update,
    replace,
    data,
    chat,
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
  const scope = spec.scope?.conversationId || chat.id;
  const { data: catalog = [] } = useMemoryCatalog(
    scope,
    data.cursor,
    value.type === "inject",
  );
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
    (!["inject", "remind"].includes(value.type) ||
      value.memory?.length ||
      value.template?.trim());
  return (
    <form
      className="bt-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) editor.save();
      }}
    >
      {top && draft.disabledReason && <p role="status">{draft.disabledReason}</p>}
      <Label>
        名称
        <Input
          autoFocus={creating}
          value={name}
          maxLength={120}
          required={top}
          placeholder={top ? "节点名称" : kinds[value.type][0]}
          onChange={(event) =>
            top
              ? update({ ...draft, title: event.target.value })
              : patch({ label: event.target.value })
          }
        />
      </Label>
      {(creating || top) && (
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
      )}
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
                onChange={(event) => editor.setKeyword(event.target.value)}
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
            );
            if (!top && name) updated.label = name;
            replace(updated);
          }}
        >
          {options(nodeTypes(phase))}
        </NativeSelect>
      </Label>
      {value.type === "inject" && (
        <Label>
          引用记忆
          <NativeSelect
            value={value.memory?.[0] || ""}
            onChange={(event) =>
              patch({
                memory: event.target.value ? [event.target.value] : undefined,
              })
            }
          >
            <NativeSelectOption value="">仅使用文字</NativeSelectOption>
            {catalog
              .filter((entry) => entry.status === "confirmed")
              .map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>
                  {entry.title}
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </Label>
      )}
      <NodeFields
        node={value}
        phase={phase}
        trigger={on}
        skills={availableSkills(data.skills)}
        patch={patch}
      />
      {top && (
        <Label>
          执行顺序
          <Input
            type="number"
            step="any"
            value={spec.order}
            onChange={(event) => setSpec({ order: Number(event.target.value) })}
          />
        </Label>
      )}
      {modifiers.includes(value.type) && !creating && (
        <Button variant="outline" onClick={() => replace(value.children![0])}>
          移除此层，保留子节点
        </Button>
      )}
      {stale && <div role="alert">节点已有更新，请取消修改后重新选择。</div>}
      <div className="bt-actions">
        <Button type="submit" disabled={!edit || !ready || stale}>
          {creating ? "创建节点" : "保存修改"}
        </Button>
        {edit && (
          <Button variant="ghost" onClick={editor.cancel}>
            取消
          </Button>
        )}
        {!edit && (
          <Button variant="ghost" className="red" onClick={editor.remove}>
            <Trash2 />
            删除节点
          </Button>
        )}
      </div>
    </form>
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
  const creating = editor.edit?.creating;
  const switchable = (entry && !entry.locked) || (draft && !item.path?.length);
  return (
    <fieldset className="bt-form" disabled={editor.busy}>
      <div className="bt-heading">
        <h2>{creating ? "新建行为树节点" : item.title}</h2>
        {!creating &&
          (switchable ? (
            <Switch
              aria-label={item.title}
              checked={draft?.enabled ?? item.enabled}
              disabled={!!editor.edit}
              onCheckedChange={editor.toggle}
            />
          ) : (
            entry?.locked && <LockKeyhole size={16} aria-label="固定节点" />
          ))}
      </div>
      {!creating && (
        <small>
          {item.subtree
            ? `${item.subtree.total} 个节点 · ${item.subtree.uses} 次触发`
            : activityText(item.stats, item.type === "condition")}
        </small>
      )}
      {!draft && <p>{item.detail}</p>}
      {entry?.node && (
        <Label>
          执行助手
          <AgentField
            shared
            title={`执行助手 · ${item.title}`}
            trigger={entry.trigger}
            value={entry.node.agent}
            change={editor.agent}
          />
        </Label>
      )}
      {acceptsChildren(item) && !editor.edit && (
        <Button variant="outline" onClick={() => add(item)}>
          <Plus />
          添加子节点
        </Button>
      )}
      {draft && <NodeForm editor={editor} />}
      {!editor.edit &&
        item.children?.map((child) => (
          <Button
            key={child.id}
            size="sm"
            variant="ghost"
            className="justify-start"
            onClick={() => editor.select(child)}
          >
            <span className="truncate">{child.title}</span>
          </Button>
        ))}
    </fieldset>
  );
}
