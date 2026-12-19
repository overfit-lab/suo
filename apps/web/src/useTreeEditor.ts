import { useEffect, useMemo, useState } from "react";
import type { Node } from "../../../packages/behavior/index.ts";
import { actionsFor, parentsFor } from "../../../packages/contracts/behavior";
import type { Workspace } from "./main";
import { action, flash } from "./api";
import { confirmChoice } from "./components/Decision";
import { createNode, nodeTypes } from "./TreeNodes";
import {
  newBranch,
  saveBranch,
  triggerDefaults,
  type Draft,
} from "./treeDraft";
import {
  acceptsChildren,
  buildTree,
  nodeId,
  type Definition,
  type Edit,
  type TreeItem,
} from "./treeModel";
import { at, moveNode, prune, setNode } from "./treeEdits";

function insert(
  parent: TreeItem,
  chat: string,
  name = "",
  previous?: Node,
): Edit {
  const trigger = parent.draft?.spec ?? triggerDefaults(parent.group!);
  const { phase } = trigger;
  const node =
    previous && Object.hasOwn(nodeTypes(phase), previous.type)
      ? previous
      : createNode(actionsFor[phase][0], phase);
  const path = parent.path ? [...parent.path, parent.children!.length] : [];
  const draft = parent.draft
    ? setRoot(
        parent.draft,
        setNode(parent.draft.spec.root, path, { ...node, label: name }),
      )
    : newBranch(name, trigger, chat, node);
  const last = parent.children?.findLast((child) => child.draft);
  if (!parent.draft && last) draft.spec.order = last.draft!.spec.order + 100;
  return { draft, path, under: parent.id, creating: true };
}
function setRoot(draft: Draft, root: Node): Draft {
  return { ...draft, spec: { ...draft.spec, root } };
}

function preview(edit: Edit): Edit {
  const { draft, keyword } = edit;
  if (
    !keyword?.trim() ||
    draft.spec.on !== "message.received" ||
    draft.spec.phase !== "event"
  )
    return edit;
  const condition = {
    ...createNode("condition", "event"),
    value: keyword.trim(),
  };
  return {
    ...edit,
    draft: setRoot(draft, {
      type: "sequence",
      children: [condition, draft.spec.root],
    }),
  };
}

export function useTreeEditor(
  { chat, data, unsaved }: Workspace,
  definition: Definition,
  reload: () => Promise<unknown>,
) {
  const [selected, selectId] = useState("");
  const [edit, change] = useState<Edit>();
  const [open, show] = useState(false);
  const [busy, lock] = useState(false);
  const original = useMemo(
    () => buildTree(definition, data.skills),
    [definition, data.skills],
  );
  const pending = useMemo(() => edit && preview(edit), [edit]);
  const model = useMemo(
    () => (pending ? buildTree(definition, data.skills, pending) : original),
    [pending, original],
  );
  const active = edit ? nodeId(edit.draft, edit.path) : selected;
  const item = model.byId.get(active);
  const current =
    edit ??
    (item?.draft
      ? {
          draft: item.draft,
          path: item.path!,
          under: item.parent!,
          creating: false,
        }
      : undefined);
  const node = current && at(current.draft.spec.root, current.path);
  const stale =
    !!edit?.draft.id &&
    original.byId.get(edit.draft.id)?.draft?.revision !== edit.draft.revision;
  const parents = [...original.byId.values()].filter(acceptsChildren);
  useEffect(() => {
    unsaved.current = !!edit;
    return () => {
      unsaved.current = false;
    };
  }, [edit, unsaved]);
  function focus(id: string) {
    change(undefined);
    selectId(id);
    show(!!id);
  }
  async function leave() {
    return (
      !busy &&
      (!edit ||
        (await confirmChoice("放弃当前节点的修改？", { accept: "放弃修改" })))
    );
  }
  async function select(next: TreeItem) {
    if (next.id === active) return show(true);
    if (await leave()) focus(next.id);
  }
  async function add(target?: TreeItem) {
    if (!(await leave())) return;
    const picked = original.byId.get(target?.id ?? selected);
    change(
      insert(
        picked && acceptsChildren(picked) ? picked : original.root,
        chat.id,
      ),
    );
    show(true);
  }
  function update(draft: Draft) {
    if (current) change({ ...current, draft });
  }
  function stage(draft: Draft) {
    const spec = { ...draft.spec, scope: { conversationId: chat.id } };
    change({
      draft: { title: draft.title, spec },
      creating: true,
      under: spec.parent,
      path: [],
    });
    show(true);
  }
  function replace(next: Node) {
    if (current)
      update(
        setRoot(
          current.draft,
          setNode(current.draft.spec.root, current.path, next),
        ),
      );
  }
  function reparent(parentId: string) {
    if (!current || !node) return;
    const parent = original.byId.get(parentId)!;
    const { draft, path } = current;
    if (current.creating && (path.length || parent.draft)) {
      change(
        insert(parent, chat.id, path.length ? node.label : draft.title, node),
      );
      return;
    }
    const group = parent.group!;
    const config = parentsFor(draft.spec.phase).includes(group)
      ? { parent: group }
      : triggerDefaults(group);
    const spec = { ...draft.spec, ...config };
    if (spec.phase !== draft.spec.phase)
      spec.root = createNode(actionsFor[spec.phase][0], spec.phase);
    change({ ...current, under: parentId, draft: { ...draft, spec } });
  }
  async function run(write: () => Promise<string>, message?: string) {
    if (busy) return;
    lock(true);
    try {
      const id = await write();
      await reload();
      focus(id);
      if (message) flash(message);
    } catch {
      await reload();
    } finally {
      lock(false);
    }
  }
  function save() {
    if (!pending || stale) return;
    return run(
      async () =>
        nodeId(await saveBranch(chat.id, pending.draft), pending.path),
      pending.creating ? "已创建节点" : "已保存",
    );
  }
  function toggle(enabled: boolean) {
    if (!item) return;
    return run(async () => {
      if (item.entry)
        await action(chat.id, "tree.toggle", {
          id: active,
          expectedRevision: definition.revision,
          enabled,
        });
      else
        await action(chat.id, enabled ? "rule.enable" : "rule.disable", {
          id: active,
          expectedRevision: current!.draft.revision,
        });
      return active;
    });
  }
  function agent(value?: string) {
    return run(async () => {
      await action(chat.id, "tree.agent", {
        id: active,
        agent: value ?? null,
        expectedRevision: definition.revision,
      });
      return active;
    });
  }
  async function remove() {
    if (!item || !current || edit) return;
    const { draft, path } = current;
    const next = prune(draft.spec.root, path);
    const parent = next ? nodeId(draft, next.parent) : draft.spec.parent;
    const target = next ? item.title : draft.title;
    if (
      !(await confirmChoice(
        "此节点及其子节点将一起移除。" +
          (path.length > (next ? next.parent.length + 1 : 0)
            ? "空出的上级节点也会一起移除。"
            : ""),
        {
          title: `删除节点「${target}」？`,
          accept: "确认删除",
          destructive: true,
        },
      ))
    )
      return;
    return run(async () => {
      if (next) await saveBranch(chat.id, setRoot(draft, next.root));
      else
        await action(chat.id, "rule.delete", {
          id: draft.id,
          expectedRevision: draft.revision,
        });
      return parent;
    }, "已删除节点");
  }
  function move(
    source: TreeItem,
    target: TreeItem,
    mode: "inside" | "before" | "after",
  ) {
    if (!source.draft || !source.path || edit || busy) return;
    const { draft, path } = source;
    if (!path.length) {
      const group = original.byId.get(target.group ?? target.parent ?? "");
      const parent = group?.group;
      if (!parent || !parentsFor(draft.spec.phase).includes(parent))
        return flash("请选择适用于当前触发时机的上级节点");
      const siblings = group.children!.filter(
        (child) => child.draft && child.id !== source.id,
      );
      const position =
        mode === "inside"
          ? siblings.length
          : siblings.findIndex((node) => node.id === target.id) +
            Number(mode === "after");
      if (position < 0 || target.id === source.id) return;
      const before = siblings[position - 1]?.draft?.spec.order;
      const after = siblings[position]?.draft?.spec.order;
      const order =
        after === undefined
          ? (before ?? 0) + 100
          : before === undefined
            ? after - 100
            : (before + after) / 2;
      if (order === before || order === after)
        return flash("相邻节点的执行顺序相同，请先在详情中调整执行顺序");
      if (parent === draft.spec.parent && order === draft.spec.order) return;
      return run(async () => {
        await saveBranch(chat.id, {
          ...draft,
          spec: { ...draft.spec, parent, order },
        });
        return source.id;
      });
    }
    if (target.draft?.id !== draft.id || !target.path)
      return flash("请选择同一分支内的节点");
    const result = moveNode(draft.spec.root, path, target.path, mode);
    if (!result) return;
    return run(async () => {
      await saveBranch(chat.id, setRoot(draft, result.root));
      return nodeId(draft, result.path);
    });
  }
  return {
    data,
    chat,
    item,
    model,
    original,
    active,
    open,
    show,
    edit,
    current,
    node,
    parents,
    stale,
    busy,
    focus,
    select,
    add,
    stage,
    replace,
    update,
    reparent,
    save,
    toggle,
    agent,
    remove,
    move,
    leave,
    cancel: () => focus(selected),
    setKeyword: (keyword: string) => edit && change({ ...edit, keyword }),
  };
}
export type TreeEditor = ReturnType<typeof useTreeEditor>;
