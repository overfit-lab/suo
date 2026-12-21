import { useEffect, useState } from "react";
import { ApiError, action, flash, type Item } from "./api";
import { Button } from "./components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./components/ui/dialog";
import { CodeEditor } from "./CodeEditor";
import { commandWarning } from "../../../packages/contracts/permissions";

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
    edits[key] !== undefined ? edits[key] : source[key];
  return {
    title: source.title,
    description: source.description,
    program: value("program"),
    test: value("test"),
    ...(value("check") !== undefined ? { check: value("check") } : {}),
    examples: source.examples ?? [],
  };
}

function useSkillDraft(chat: string, skill: Item, source?: Item) {
  const [edits, setEdits] = useState<Edits>({});
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setEdits({}), [skill.id, skill.hash]);
  useEffect(() => setIssue(""), [edits]);
  const value = (key: PartKey) => edits[key] ?? String(source?.[key] ?? "");
  const changed = skillParts.some(
    ([key]) => value(key) !== String(source?.[key] ?? ""),
  );
  async function submit(done: (target: Item) => void | Promise<void>) {
    if (!source || busy) return;
    setBusy(true);
    try {
      const target = changed
        ? await action(chat, "skill.add", {
            id: skill.id,
            expectedRevision: skill.revision,
            title: source.title,
            skill: skillPayload(source, edits),
          })
        : skill;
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

export function SkillAuthorizeDialog({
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
  const { busy, issue, submit, value, changed, setEdits } = useSkillDraft(
    chat,
    skill,
    source,
  );
  const file = files.find(([, label]) => label === tab) ?? files[0];
  function confirm() {
    if (skill.executionGranted) return submit(onDone);
    return submit(async (target) => {
      await action(chat, "skill.authorize", {
        id: target.id,
        expectedRevision: target.revision,
        hash: target.hash,
        confirmed: true,
      });
      if (changed) flash("已保存为版本 v" + target.version + " 并授权运行");
      onDone(target);
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="modal decision wide" showCloseButton={false}>
        <header>
          <DialogTitle>
            {(skill.executionGranted ? "查看源码 · " : "授权运行 · ") +
              skill.title +
              " · 版本 " +
              skill.version}
          </DialogTitle>
        </header>
        <form
          className="modal-body"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <DialogDescription>
            {commandWarning +
              " 程序、测试和检查器均可调用工具，读写文件、联网、访问记忆和调用其他技能。授权对所有场景及自动运行生效，请核对全部源码。"}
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
              修改将保存为新版本，原版本保持不变。
            </small>
          )}
          <div className="flex items-center justify-end gap-2 mt-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            {changed && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setEdits({})}
              >
                还原
              </Button>
            )}
            {(!skill.executionGranted || changed) && (
              <Button
                type="submit"
                variant={skill.executionGranted ? "default" : "destructive"}
                disabled={busy}
              >
                {skill.executionGranted
                  ? "保存修改"
                  : changed
                    ? "保存并授权新版本"
                    : "仅授权此版本"}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
