import { actionsFor } from "../../../packages/contracts/behavior";
import { Badge } from "./components/ui/badge";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import type { Node } from "../../../packages/behavior/index.ts";
import type { Workspace } from "./main";
import { api, flash } from "./api";
import { Button } from "./components/ui/button";
import { confirmChoice } from "./components/Decision";
import {
  availableSkills,
  saveBranch,
  triggerTitle,
  type Draft,
} from "./treeDraft";
import {
  kinds,
  states,
  branches,
  modifiers,
  summary,
  startZoom,
  createNode,
  at,
  keyOf,
  type Preview,
} from "./TreeNodes";
export function useTreeEditor(
  { data, chat }: Workspace,
  initial: Draft,
  initialPath?: number[],
) {
  const rules = data.rules;
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(saved),
    [path, focus] = useState<number[] | null>(initialPath ?? null),
    [preview, trial] = useState<Preview>(),
    [testing, test] = useState(false),
    [sample, example] = useState(""),
    [conflict, check] = useState(false),
    [zoom, scale] = useState(startZoom),
    [busy, lock] = useState(false);
  const [past, undoStack] = useState<Draft[]>([]),
    [future, redoStack] = useState<Draft[]>([]);
  const dirty = saved !== draft;
  const canvas = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = canvas.current;
    if (!view) return;
    function centerSelection() {
      if (!view) return;
      const selected = view.querySelector<HTMLElement>("[aria-pressed=true]");
      if (!selected) return;
      const viewport = view.getBoundingClientRect();
      const node = selected.getBoundingClientRect();
      view.scrollLeft +=
        node.left + node.width / 2 - viewport.left - viewport.width / 2;
      if (node.bottom > viewport.bottom - 48 || node.top < viewport.top)
        view.scrollTop += node.top - viewport.top - 32;
    }
    centerSelection();
    const observer = new ResizeObserver(centerSelection);
    observer.observe(view);
    return () => observer.disconnect();
  }, [zoom, saved.id, path]);
  const selectedPath = path && keyOf(path);
  useLayoutEffect(() => {
    if (inspector.current) inspector.current.scrollTop = 0;
  }, [selectedPath, testing, saved.id]);
  const latest = rules.find((rule) => rule.id === saved.id);
  const stale = latest && latest.revision > Number(saved.revision);
  useEffect(() => {
    if (!dirty && latest && latest.revision > Number(saved.revision))
      load(latest as unknown as Draft);
  }, [dirty, latest, saved.revision]);
  const { spec } = draft;
  const { root, on, phase } = spec;
  const skills = availableSkills(
    data.skills,
    spec.scope?.conversationId || chat.id,
  );
  const current = path ? at(root, path) : null;
  const siblings = path?.length ? at(root, path.slice(0, -1)).children! : [];
  const index = path?.at(-1) ?? 0;
  const title = triggerTitle(spec);
  function load(next: Draft) {
    example("");
    check(false);
    setSaved(next);
    setDraft(next);
    undoStack([]);
    redoStack([]);
    focus(null);
    trial(undefined);
    test(false);
    scale(startZoom());
  }
  async function open(next: Draft) {
    if (
      (!dirty && draft.id) ||
      (await confirmChoice("当前修改尚未保存，放弃修改并切换？", {
        accept: "放弃修改",
      }))
    )
      load(next);
  }
  function change(next: Draft) {
    undoStack([...past.slice(-39), draft]);
    redoStack([]);
    setDraft(next);
    trial(undefined);
  }
  function update(fields: Partial<Draft["spec"]>) {
    change({ ...draft, spec: { ...spec, ...fields } });
  }
  function replace(node: Node) {
    if (!path) return;
    const copy = structuredClone(root);
    if (path.length) at(copy, path.slice(0, -1)).children![index] = node;
    update({ root: path.length ? copy : node });
  }
  function patch(fields: Record<string, unknown>) {
    if (current) replace({ ...current, ...fields });
  }
  function append(parentPath: number[], type: string) {
    const copy = structuredClone(root);
    const parent = at(copy, parentPath);
    const child = createNode(type, phase);
    if (branches.includes(parent.type)) {
      const children = parent.children!;
      focus([...parentPath, children.length]);
      children.push(child);
      update({ root: copy });
    } else {
      focus([1]);
      update({ root: { type: "sequence", children: [copy, child] } });
    }
    test(false);
  }
  function move(offset: -1 | 1) {
    if (!path) return;
    const copy = structuredClone(root),
      parent = path.slice(0, -1),
      children = at(copy, parent).children!;
    const [removed] = children.splice(index, 1);
    children.splice(index + offset, 0, removed);
    focus([...parent, index + offset]);
    update({ root: copy });
  }
  // Prune single-child ancestors up to the first parent with remaining siblings.
  const cut = path?.slice() ?? [];
  while (cut.length && at(root, cut.slice(0, -1)).children!.length === 1)
    cut.pop();
  async function removeNode() {
    if (!current || !path || !cut.length) return;
    const prompt =
      (current.children
        ? "该节点及其全部子节点会一起移除。"
        : "该节点会从分支中移除。") +
      (cut.length < path.length ? "空出的上级节点也会一起移除。" : "") +
      "保存后生效，保存前可以撤销。";
    if (
      !(await confirmChoice(prompt, {
        title: `删除节点「${kinds[current.type][0]}」？`,
        accept: "确认删除",
        destructive: true,
      }))
    )
      return;
    const copy = structuredClone(root);
    const parent = cut.slice(0, -1);
    at(copy, parent).children!.splice(cut.at(-1)!, 1);
    focus(parent);
    update({ root: copy });
  }
  function history(back: boolean) {
    const stack = back ? past : future;
    if (!stack.length) return;
    undoStack(back ? past.slice(0, -1) : [...past, draft]);
    redoStack(back ? [...future, draft] : future.slice(0, -1));
    setDraft(stack.at(-1)!);
    focus(null);
    trial(undefined);
  }
  async function save() {
    lock(true);
    try {
      const result = await saveBranch(chat.id, draft);
      load(result);
      flash("已保存");
    } finally {
      lock(false);
    }
  }
  async function simulate() {
    lock(true);
    try {
      trial(
        await api("actions", {
          chat: chat.id,
          op: "rule.preview",
          args: {
            spec,
            event: { title: sample, text: sample, conflict, source: "web" },
            action: { name: on, status: "completed" },
          },
        }),
      );
    } finally {
      lock(false);
    }
  }
  const allowed = (type: string) =>
    branches.includes(type) ||
    modifiers.includes(type) ||
    type === "condition" ||
    actionsFor[phase].includes(type);
  const types = Object.fromEntries(
    Object.entries(kinds)
      .filter(([key]) => allowed(key))
      .map(([key, [label]]) => [key, label]),
  );
  function render(node: Node, location: number[]): ReactNode {
    const [name, Icon] = kinds[node.type];
    const key = keyOf(location);
    const status = preview?.trace.find((step) => step.path === key)?.status;
    return (
      <li key={key}>
        <Button
          variant="plain"
          size="plain"
          type="button"
          className="tree-node"
          data-family={
            node.children
              ? "group"
              : node.type === "condition"
                ? "condition"
                : "action"
          }
          aria-pressed={!!path && keyOf(path) === key}
          onClick={() => {
            focus(location);
            test(false);
          }}
        >
          <span className="tree-icon">
            <Icon />
          </span>
          <span>
            <b>{name}</b>
            <small title={summary(node, skills)}>{summary(node, skills)}</small>
          </span>
          {preview && (
            <Badge variant="secondary" data-status={status}>
              {status ? states[status] : "跳过"}
            </Badge>
          )}
        </Button>
        {(branches.includes(node.type) || modifiers.includes(node.type)) &&
          node.children && (
            <ul>
              {node.children.map((child, position) =>
                render(child, [...location, position]),
              )}
            </ul>
          )}
      </li>
    );
  }
  return {
    data,
    chat,
    rules,
    saved,
    draft,
    path,
    focus,
    preview,
    trial,
    testing,
    test,
    sample,
    example,
    conflict,
    check,
    zoom,
    scale,
    busy,
    past,
    future,
    dirty,
    canvas,
    inspector,
    latest,
    stale,
    spec,
    root,
    on,
    phase,
    skills,
    current,
    siblings,
    index,
    title,
    load,
    open,
    change,
    update,
    replace,
    patch,
    move,
    removeNode: cut.length ? removeNode : undefined,
    append,
    history,
    save,
    simulate,
    types,
    render,
  };
}
export type TreeEditor = ReturnType<typeof useTreeEditor>;
