import type { TreeEdit } from "../../../../packages/contracts/tree.ts";
import { useEffect, useMemo, useState } from "react";
import type { Node } from "../../../../packages/behavior/index.ts";
import { actionsFor, parentsFor } from "../../../../packages/contracts/behavior.ts";
import {
  isNodeType,
  nodeAllowedInPhase,
} from "../../../../packages/contracts/nodes.ts";
import { useAutomation, useCalendar } from "../api/queries";
import { action, flash } from "../api/api";
import { confirmChoice } from "../components/Decision";
import { createNode } from "./treeNodeModel.ts";
import {
  LIFE_CONVERSATION,
  newBranch,
  saveBranch,
  type Draft,
} from "./treeDraft";
import { triggerDefaults } from "./treeTriggers";
import type { ConditionResources } from "./treeConditions.ts";
import {
  acceptsChildren,
  buildTree,
  nodeId,
  type Definition,
  type Edit,
  type TreeItem,
} from "./treeModel";
import { at, moveNode, prune, setNode } from "./treeEdits";

function insert(parent: TreeItem, name = "", previous?: Node): Edit {
  const trigger = parent.draft?.spec ?? triggerDefaults(parent.group ?? "root");
  const { phase, on } = trigger;
  const node =
    previous &&
    isNodeType(previous.type) &&
    nodeAllowedInPhase(previous.type, phase)
      ? previous
      : createNode(actionsFor[phase][0], phase, undefined, on);
  const path = parent.path ? [...parent.path, parent.children!.length] : [];
  const draft = parent.draft
    ? setRoot(
        parent.draft,
        setNode(parent.draft.spec.root, path, { ...node, label: name }),
      )
    : newBranch(name, trigger, node);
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

import type { Workspace } from "../main";

export function useTreeEditor(
  { data, unsaved }: Pick<Workspace, "data" | "unsaved">,
  definition: Definition,
  reload: () => Promise<unknown>,
) {
  const automation = useAutomation();
  const calendar = useCalendar();
  const skills = automation.data?.skills ?? [];
  const schedules = calendar.data?.schedules ?? [];
  const [selected, selectId] = useState("");
  const [edit, change] = useState<Edit>();
  const [addingEntry, setAddingEntry] = useState<string>();
  const [open, show] = useState(false);
  const [busy, lock] = useState(false);
  const resources = useMemo<ConditionResources>(
    () => ({
      schedules,
      projects: data.projects,
      conversations: data.conversations,
    }),
    [schedules, data.projects, data.conversations],
  );
  const original = useMemo(
    () => buildTree(definition, skills, undefined, resources),
    [definition, skills, resources],
  );
  const pending = useMemo(() => edit && preview(edit), [edit]);
  const model = useMemo(
    () =>
      pending
        ? buildTree(definition, skills, pending, resources)
        : original,
    [pending, original, definition, skills, resources],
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
    unsaved.current = !!edit || !!addingEntry;
    return () => {
      unsaved.current = false;
    };
  }, [edit, addingEntry, unsaved]);

  function focus(id: string) {
    change(undefined);
    setAddingEntry(undefined);
    selectId(id);
    show(!!id);
  }

  async function leave() {
    return (
      !busy &&
      ((!edit && !addingEntry) ||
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
    if (picked?.entry && !picked.group && acceptsChildren(picked)) {
      focus(picked.id);
      setAddingEntry(picked.id);
      return;
    }
    change(insert(picked && acceptsChildren(picked) ? picked : original.root));
    show(true);
  }

  function update(draft: Draft) {
    if (current) change({ ...current, draft });
  }

  function stage(draft: Draft) {
    const spec = { ...draft.spec };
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

  async function reparent(parentId: string) {
    if (!current || !node) return;
    const parent = original.byId.get(parentId);
    const group = parent?.group;
    if (!parent || !group) return;
    const { draft, path } = current;
    const trigger = parent.draft?.spec ?? triggerDefaults(group);
    if (current.creating && (path.length || parent.draft)) {
      if (!nodeAllowedInPhase(node.type, trigger.phase)) {
        const accepted = await confirmChoice(
          "切换触发时机会替换当前节点和子节点。",
          { accept: "切换" },
        );
        if (!accepted) return;
      }
      change(insert(parent, path.length ? node.label : draft.title, node));
      return;
    }
    const config = parentsFor(draft.spec.phase).includes(group)
      ? { parent: group }
      : triggerDefaults(group);
    const spec = { ...draft.spec, ...config };
    if (spec.phase !== draft.spec.phase) {
      const accepted = await confirmChoice(
        "切换触发时机会替换当前节点和子节点。",
        { accept: "切换" },
      );
      if (!accepted) return;
      spec.root = createNode(actionsFor[spec.phase][0], spec.phase);
    }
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
      async () => nodeId(await saveBranch(pending.draft), pending.path),
      pending.creating ? "已创建节点" : "已保存",
    );
  }

  function toggle(enabled: boolean) {
    if (!item) return;
    return run(async () => {
      if (item.entry)
        await action(LIFE_CONVERSATION, "tree.toggle", {
          id: active,
          expectedRevision: definition.revision,
          enabled,
        });
      else
        await action(LIFE_CONVERSATION, enabled ? "rule.enable" : "rule.disable", {
          id: active,
          expectedRevision: current!.draft.revision,
        });
      return active;
    });
  }

  function agent(selection: {
    agent?: string;
    model?: string;
    effort?: string;
  }) {
    return run(async () => {
      await action(LIFE_CONVERSATION, "tree.agent", {
        id: active,
        agent: selection.agent ?? null,
        model: selection.model ?? null,
        effort: selection.effort ?? null,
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
      if (next) await saveBranch(setRoot(draft, next.root));
      else
        await action(LIFE_CONVERSATION, "rule.delete", {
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
        await saveBranch({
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
      await saveBranch(setRoot(draft, result.root));
      return nodeId(draft, result.path);
    });
  }

  return {
    data,
    item,
    model,
    original,
    resources,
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
    revision: definition.revision,
    limits: definition.limits,
    addingEntry,
    startAddEntry: (id: string) => setAddingEntry(id),
    cancelAddEntry: () => setAddingEntry(undefined),
    policy: (editOp: TreeEdit) =>
      run(
        async () => {
          const result = await action<{ nodeId?: string } | undefined>(
            LIFE_CONVERSATION,
            "tree.edit",
            {
              id: active,
              edit: editOp,
              expectedRevision: definition.revision,
            },
          );
          setAddingEntry(undefined);
          return (
            result?.nodeId ??
            (editOp.op === "unwrap"
              ? (item?.children?.[0]?.id ?? "root")
              : active)
          );
        },
        editOp.op === "add"
          ? "已添加节点"
          : editOp.op === "remove"
            ? "已删除节点"
            : "已保存",
      ),
    saveLimits: (limits: Record<string, number>) =>
      run(async () => {
        await action(LIFE_CONVERSATION, "tree.learning", {
          limits,
          expectedRevision: definition.revision,
        });
        return active;
      }, "已保存"),
    reorderEntry: (id: string, parent: string, index: number) =>
      run(async () => {
        await action(LIFE_CONVERSATION, "tree.edit", {
          id,
          edit: { op: "move", parent, index },
          expectedRevision: definition.revision,
        });
        return id;
      }),
    agent,
    skills,
    schedules,
    remove,
    move,
    leave,
    cancel: () => focus(selected),
    setKeyword: (keyword: string) => edit && change({ ...edit, keyword }),
  };
}

export type TreeEditor = ReturnType<typeof useTreeEditor>;
