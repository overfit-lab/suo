import { useState } from "react";
import { ClipboardCopy, Download } from "lucide-react";
import { api, flash } from "./api";
import { Button } from "./components/ui/button";

import { Label } from "./components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Textarea } from "./components/ui/textarea";
import type { Draft } from "./treeDraft";
import { triggerTitle } from "./treeConditions";
import { download } from "./treeExport";
import type { TreeEditor } from "./useTreeEditor";
import { summary } from "./TreeNodes";
import type { Node } from "../../../packages/behavior/index.ts";

function BranchSummary({ node, editor }: { node: Node; editor: TreeEditor }) {
  return (
    <li>
      {node.label && `${node.label} · `}
      {summary(node, editor.data.skills, editor.limits)}
      {node.children && (
        <ul className="pl-4">
          {node.children.map((child, index) => (
            <BranchSummary key={index} node={child} editor={editor} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function TreeShare({ editor }: { editor: TreeEditor }) {
  const [scope, choose] = useState(editor.item?.draft?.id ?? "");
  const roots = [...editor.original.byId.values()].filter(
    (node) => node.draft && !node.path?.length,
  );
  const branches = roots
    .filter((node) => !scope || scope === node.id)
    .map(({ draft }) => {
      const { title, spec } = draft!;
      const { scope, ...portable } = spec;
      return { title, spec: portable };
    });
  const text = JSON.stringify(
    { branches },
    (key, value) => (key === "leafId" ? undefined : value),
    2,
  );
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      flash("已复制分享内容");
    } catch {
      flash("请使用导出文件分享");
    }
  }
  if (!roots.length) return <p>创建自定义节点后即可分享。</p>;
  return (
    <div className="bt-form">
      <Label>
        分享范围
        <NativeSelect
          value={scope}
          onChange={(event) => choose(event.target.value)}
        >
          <NativeSelectOption value="">全部自定义分支</NativeSelectOption>
          {roots.map((node) => (
            <NativeSelectOption key={node.id} value={node.id}>
              {node.title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Label>
      <p>包含节点文字和触发条件。技能和记忆仅保留引用。请在分享前核对内容。</p>
      <div className="bt-actions">
        <Button
          variant="outline"
          onClick={() =>
            download(
              new Blob([text], { type: "application/json" }),
              "行为树.json",
            )
          }
        >
          <Download />
          导出文件
        </Button>
        <Button onClick={copy}>
          <ClipboardCopy />
          复制分享内容
        </Button>
      </div>
      <Textarea aria-label="分享内容" readOnly rows={10} value={text} />
    </div>
  );
}

export function TreeImport({
  editor,
  stage,
}: {
  editor: TreeEditor;
  stage: (draft: Draft) => void;
}) {
  const [text, change] = useState("");
  const [branches, load] = useState<Draft[]>([]);
  const [index, choose] = useState(0);
  const [busy, lock] = useState(false);
  const current = branches[index];
  function update(next: string) {
    change(next);
    load([]);
    choose(0);
  }
  async function preview() {
    lock(true);
    try {
      load(await api<Draft[]>("tree/import-preview", JSON.parse(text)));
    } catch (error) {
      if (error instanceof SyntaxError) flash("请粘贴完整的分享内容");
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset className="bt-form" disabled={busy}>
      <Label>
        选择文件
        <input
          type="file"
          accept=".json,application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (file) update(await file.text());
          }}
        />
      </Label>
      <Label>
        粘贴分享内容
        <Textarea
          rows={4}
          value={text}
          onValueChange={(nextValue) => update(nextValue)}
        />
      </Label>
      <Button variant="outline" disabled={!text.trim()} onClick={preview}>
        预览导入
      </Button>
      {current && (
        <>
          <Label>
            选择分支
            <NativeSelect
              value={index}
              onChange={(event) => choose(Number(event.target.value))}
            >
              {branches.map((branch, position) => (
                <NativeSelectOption key={position} value={position}>
                  {branch.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          <strong>{triggerTitle(current.spec)}</strong>
          <ul>
            <BranchSummary editor={editor} node={current.spec.root} />
          </ul>
          {[...editor.original.byId.values()].some(
            (node) => node.draft && node.title === current.title,
          ) && <p>已有同名节点，导入会新建一份。</p>}
          <Button onClick={() => stage(current)}>在行为树中编辑</Button>
        </>
      )}
    </fieldset>
  );
}
