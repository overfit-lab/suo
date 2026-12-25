import { useEffect, useState } from "react";
import { ApiError, action, flash, type Item } from "../api/api";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../components/ui/dialog";
import { CodeEditor } from "../shared/CodeEditor";
import { commandWarning } from "../../../../packages/contracts/permissions";

export type PartKey = "program" | "test" | "check";
export type Part = [PartKey, string];
type Edits = Partial<Record<PartKey, string>>;

export const skillParts: Part[] = [
  ["program", "程序"],
  ["test", "测试"],
  ["check", "检查器"],
];

function skillPayload(source: Item, edits: Edits) {
  const value = (key: PartKey) =>
    edits[key] !== undefined ? edits[key] : String(source[key] ?? "");
  const program = value("program");
  const test = value("test");
  const check = value("check");
  return {
    title: source.title,
    description: source.description,
    ...(program.trim() ? { program } : {}),
    ...(test.trim() ? { test } : {}),
    ...(check.trim() ? { check } : {}),
    examples: source.examples ?? [],
  };
}

function useSkillDraft(chat: string, skill: Item, source: Item) {
  const [edits, setEdits] = useState<Edits>({});
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setEdits({});
    setIssue("");
  }, [skill.id, source.revision]);
  useEffect(() => setIssue(""), [edits]);
  const value = (key: PartKey) =>
    edits[key] ?? String(source[key] ?? "");
  const changed = skillParts.some(
    ([key]) => value(key) !== String(source[key] ?? ""),
  );
  async function submit(done: (target: Item) => void | Promise<void>) {
    if (busy || !changed) return;
    setBusy(true);
    try {
      const target = await action<Item>(chat, "skill.add", {
        id: skill.id,
        expectedRevision: source.revision,
        title: source.title,
        skill: skillPayload(source, edits),
      });
      flash(
        target.pendingVersion != null
          ? "已保存新版本，等待审核"
          : "已保存新版本",
      );
      await done(target);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      setIssue(error.message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, issue, submit, value, changed, setEdits };
}

export function SkillEditorDialog({
  chat,
  skill,
  source,
  files,
  onClose,
  onDone,
}: {
  skill: Item;
  chat: string;
  source: Item;
  files: Part[];
  onClose: () => void;
  onDone: (skill: Item) => void;
}) {
  const [tab, select] = useState(files[0]?.[1] ?? "程序");
  const { busy, issue, submit, value, changed, setEdits } =
    useSkillDraft(chat, skill, source);
  const file = files.find(([, label]) => label === tab) ?? files[0];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="modal decision wide" showCloseButton={false}>
        <header>
          <DialogTitle>查看源码 · {skill.title}</DialogTitle>
        </header>
        <form
          className="modal-body"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(onDone);
          }}
        >
          <DialogDescription>
            {commandWarning +
              " 程序在独立 Node.js 子进程中运行，可读写工作区文件和联网。修改保存为新版本；程序型技能提交程序和测试后会自动自测，通过后按学习模式生效或等待审核。"}
          </DialogDescription>
          {issue && <p role="alert">{issue}</p>}
          <div className="skill-tabs">
            {files.map(([key, label]) => (
              <button
                type="button"
                key={key}
                aria-pressed={file?.[0] === key}
                disabled={busy}
                onClick={() => select(label)}
              >
                {label}
              </button>
            ))}
          </div>
          {file && (
            <CodeEditor
              key={file[0]}
              className="skill-code"
              value={value(file[0])}
              onChange={(next) =>
                setEdits((current) => ({ ...current, [file[0]]: next }))
              }
              label={file[1] + "代码"}
              language="javascript"
              dir="ltr"
            />
          )}
          {changed && (
            <small className="skill-dirty">
              修改将保存为新版本，当前版本保持不变。
            </small>
          )}
          <div className="flex items-center justify-end gap-2 mt-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              关闭
            </Button>
            {changed && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setEdits({})}
                >
                  还原
                </Button>
                <Button type="submit" disabled={busy}>
                  保存为新版本
                </Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
