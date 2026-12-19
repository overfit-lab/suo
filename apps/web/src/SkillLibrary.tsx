import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, FileCode2 } from "lucide-react";
import { api, action, flash, type Item, timestamp } from "./api";
import { ConfigurationList } from "./ConfigurationList";
import { type ConfigurationState, json } from "./useConfiguration";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./components/ui/dialog";
import { CodeEditor } from "./CodeEditor";
import { commandWarning } from "../../../packages/contracts/permissions";
import type { Node } from "../../../packages/behavior/evaluator";
import { stateLabels } from "../../../packages/contracts/labels";
import "./skills.css";

type PartKey = "program" | "test" | "check";
type Part = [PartKey, string];
type Edits = Partial<Record<PartKey, string>>;

const parts: Part[] = [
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
    ...(source.permissions ? { permissions: source.permissions } : {}),
    program: value("program"),
    test: value("test"),
    ...(value("check") !== undefined ? { check: value("check") } : {}),
    examples: source.examples ?? [],
  };
}

function saveRevision(
  skill: Item,
  source: Item,
  edits: Edits,
): Promise<Item> {
  return action(skill.chat, "skill.add", {
    id: skill.id,
    expectedRevision: skill.revision,
    title: source.title,
    skill: skillPayload(source, edits),
  });
}

function references(node: Node, id: string): boolean {
  return (
    (node.type === "skill" && node.skillId === id) ||
    !!node.children?.some((child) => references(child, id))
  );
}
function Evidence({ skill }: { skill: Item }) {
  const records = useQuery({
    queryKey: ["skillEvidence", skill.id, skill.revision],
    queryFn: () => api<Item[]>("skills/" + skill.id + "/evidence"),
  });
  if (!records.data)
    return <p>{records.isError ? "读取记录失败" : "加载中…"}</p>;
  if (!records.data.length) return <p>暂无记录</p>;
  return records.data.map((row) => (
    <div className="row" key={row.id}>
      <span>
        {row.kind === "skillTest" ? "自测" : row.trial ? "试运行" : "执行"} ·{" "}
        {row.kind === "skillTest"
          ? row.ok
            ? "通过"
            : "失败"
          : stateLabels[row.status] || "待核对"}
      </span>
      <small>{timestamp(row.created)}</small>
    </div>
  ));
}

function AuthorizeDialog({
  skill,
  source,
  files,
  onClose,
  onDone,
}: {
  skill: Item;
  source: Item;
  files: Part[];
  onClose: () => void;
  onDone: (skill: Item) => void;
}) {
  const [tab, select] = useState(files[0]?.[1] ?? "程序");
  const [edits, setEdits] = useState<Edits>({});
  const [busy, setBusy] = useState(false);
  const file = files.find(([, label]) => label === tab) ?? files[0];
  const value = (key: PartKey) =>
    edits[key] !== undefined ? edits[key] : String(source[key] ?? "");
  const changed = files.some(([key]) => {
    const edit = edits[key];
    return edit !== undefined && edit !== String(source[key] ?? "");
  });
  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      let target = skill;
      if (changed) target = await saveRevision(skill, source, edits);
      await action(skill.chat, "skill.shell", {
        id: target.id,
        expectedRevision: target.revision,
        hash: target.hash,
        confirmed: true,
      });
      flash(
        changed
          ? "已保存为版本 v" + target.version + " 并授权 Shell"
          : "已完成",
      );
      onDone(target);
    } finally {
      setBusy(false);
    }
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
            {"授权 Shell · " + skill.title + " · 版本 " + skill.version}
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
              " 程序、测试和检查器均可执行命令，包括行为树自动运行时。请核对全部源码。"}
          </DialogDescription>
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
              确认后会保存为新版本，需要重新自测、核验并授权。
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
            <Button type="submit" variant="destructive" disabled={busy}>
              仅授权此版本
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Inspect({
  skill,
  state,
  choose,
}: {
  skill: Item;
  state: ConfigurationState;
  choose: (id?: string) => void;
}) {
  const [tab, select] = useState("程序");
  const [edits, setEdits] = useState<Edits>({});
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState(false);
  const shell = skill.permissions?.includes("shell");
  const rules = state.data.rules.filter(
    (rule) => rule.spec?.root && references(rule.spec.root, skill.id),
  );
  const detail = useQuery({
    queryKey: ["skill", skill.id, skill.hash],
    queryFn: () => api<Item>("skills/" + skill.id),
    enabled: skill.kindName === "program",
  });
  useEffect(() => {
    setEdits({});
    setReview(false);
  }, [skill.id, skill.hash]);
  if (skill.kindName !== "program")
    return <small>说明型技能 · 供助手参考</small>;
  if (!detail.data) return <p>{detail.isError ? "读取技能失败" : "加载中…"}</p>;
  const source = detail.data;
  const files = parts.filter(([key]) => source[key]);
  const tabs = [...files.map(([, label]) => label), "样本", "运行记录"];
  const file = files.find(([, label]) => tab === label);
  const value = (key: PartKey) =>
    edits[key] !== undefined ? edits[key] : String(source[key] ?? "");
  const changed = files.some(([key]) => {
    const edit = edits[key];
    return edit !== undefined && edit !== String(source[key] ?? "");
  });
  async function save() {
    if (!changed || saving) return;
    setSaving(true);
    try {
      const saved = await saveRevision(skill, source, edits);
      setEdits({});
      flash("已保存为版本 v" + saved.version + "，请重新自测并核验");
      choose(saved.id);
    } finally {
      setSaving(false);
    }
  }
  async function authorize() {
    if (!skill.shellGranted) {
      setReview(true);
      return;
    }
    await state.run("shell", skill, {
      confirmed: true,
      hash: source.hash,
      revoke: true,
    });
  }
  return (
    <>
      <div className="skill-meta">
        <span>
          程序技能 ·{" "}
          {skill.tested?.ok ? "自测通过" : skill.tested ? "自测失败" : "待自测"}
        </span>
        <span>
          {shell
            ? skill.shellGranted
              ? "Shell 已授权"
              : "Shell 待授权"
            : "仅计算"}
        </span>
      </div>
      {skill.tested?.reason && <p role="alert">{skill.tested.reason}</p>}
      <div className="skill-tabs">
        {tabs.map((label) => (
          <button
            key={label}
            aria-pressed={tab === label}
            onClick={() => select(label)}
          >
            {label}
          </button>
        ))}
      </div>
      {file && (
        <>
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
          {changed && (
            <div className="skill-code-actions">
              <small>
                保存为新版本后需重新自测、核验{shell ? "并授权 Shell" : ""}。
              </small>
              <div className="row">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => setEdits({})}
                >
                  还原
                </Button>
                <Button
                  size="sm"
                  disabled={saving || state.busy}
                  onClick={save}
                >
                  保存修改
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {tab === "样本" &&
        (source.examples.length ? (
          source.examples.map(
            (example: { input: unknown; expected: unknown }, index: number) => (
              <div key={index}>
                <small>输入 {index + 1}</small>
                <pre className="skill-code">{json(example.input)}</pre>
                <small>预期结果</small>
                <pre className="skill-code">{json(example.expected)}</pre>
              </div>
            ),
          )
        ) : (
          <p>暂无样本</p>
        ))}
      {tab === "运行记录" && <Evidence skill={skill} />}
      <p>
        行为树 ·{" "}
        {rules.length
          ? rules
              .map((rule) => rule.title + (rule.enabled ? "" : "（已停用）"))
              .join("、")
          : "尚未关联规则"}
      </p>
      {shell && (
        <div className="skill-access">
          <p>{commandWarning} 授权覆盖本版本的程序、测试和检查器。</p>
          <Button
            size="sm"
            variant="outline"
            disabled={state.busy}
            onClick={authorize}
          >
            {skill.shellGranted ? "撤销 Shell 授权" : "审阅并授权 Shell"}
          </Button>
        </div>
      )}
      {review && (
        <AuthorizeDialog
          skill={skill}
          source={source}
          files={files}
          onClose={() => setReview(false)}
          onDone={(saved) => {
            setReview(false);
            if (saved.id !== skill.id) choose(saved.id);
          }}
        />
      )}
    </>
  );
}

export function SkillLibrary(state: ConfigurationState) {
  const [search, filter] = useState("");
  const [selection, select] = useState<string>();
  const groups = Map.groupBy(state.rows, (row) => row.skillId);
  const query = search.trim().toLowerCase();
  const matches = [...groups.values()]
    .map((group) => group.sort((left, right) => right.version - left.version))
    .filter((group) =>
      group.some((skill) =>
        (skill.title + " " + skill.description).toLowerCase().includes(query),
      ),
    );
  const versions =
    matches.find((group) => group.some((skill) => skill.id === selection)) ??
    matches[0];
  const selected =
    versions?.find((skill) => skill.id === selection) ?? versions?.[0];
  function choose(id?: string) {
    select(id);
    state.setTrial(undefined);
    state.set(null);
    state.verify(null);
  }
  if (!state.rows.length) return null;
  return (
    <div className="skill-library">
      <div className="skill-catalog">
        <Input
          type="search"
          aria-label="搜索技能"
          placeholder="搜索技能"
          value={search}
          disabled={state.busy}
          onChange={(event) => {
            filter(event.target.value);
            choose();
          }}
        />
        <div>
          {matches.map(([latest, ...older]) => {
            const Icon = latest.kindName === "program" ? FileCode2 : FileText;
            const active = [latest, ...older].filter((skill) => skill.enabled);
            return (
              <button
                key={latest.skillId}
                disabled={state.busy}
                aria-pressed={latest.skillId === selected?.skillId}
                onClick={() => choose(latest.id)}
              >
                <Icon size={17} />
                <span>
                  {latest.title}
                  <small>
                    {active.length
                      ? "已启用 · " +
                        active.map((skill) => "v" + skill.version).join("、")
                      : "未启用"}
                  </small>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {!selected ? (
        <p>没有匹配的技能</p>
      ) : (
        <div className="skill-detail">
          <label>
            技能版本{" "}
            <select
              aria-label="技能版本"
              value={selected.id}
              disabled={state.busy}
              onChange={(event) => choose(event.target.value)}
            >
              {versions.map((skill) => (
                <option key={skill.id} value={skill.id}>
                  版本 {skill.version} · {skill.enabled ? "已启用" : "未启用"}
                </option>
              ))}
            </select>
          </label>
          <ConfigurationList {...state} key={selected.id} rows={[selected]}>
            <Inspect state={state} skill={selected} choose={choose} />
          </ConfigurationList>
        </div>
      )}
    </div>
  );
}
