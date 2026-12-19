import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, FileCode2 } from "lucide-react";
import { ApiError, api, action, flash, type Item, timestamp } from "./api";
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
import { referencesSkill } from "../../../packages/behavior/skillReferences";
import { SkillToolbar } from "./SkillToolbar";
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
    program: value("program"),
    test: value("test"),
    ...(value("check") !== undefined ? { check: value("check") } : {}),
    examples: source.examples ?? [],
  };
}

function useSkillDraft(skill: Item, source?: Item) {
  const [edits, setEdits] = useState<Edits>({});
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setEdits({}), [skill.id, skill.hash]);
  useEffect(() => setIssue(""), [edits]);
  const value = (key: PartKey) => edits[key] ?? String(source?.[key] ?? "");
  const changed = parts.some(
    ([key]) => value(key) !== String(source?.[key] ?? ""),
  );
  async function submit(done: (target: Item) => void | Promise<void>) {
    if (!source || busy) return;
    setBusy(true);
    try {
      const target = changed
        ? await action(skill.chat, "skill.add", {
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
  const { busy, issue, submit, value, changed, setEdits } = useSkillDraft(
    skill,
    source,
  );
  const file = files.find(([, label]) => label === tab) ?? files[0];
  function confirm() {
    return submit(async (target) => {
      await action(skill.chat, "skill.authorize", {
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
            {"授权运行 · " + skill.title + " · 版本 " + skill.version}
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
              " 程序、测试和检查器均可调用工具，读写文件、联网、访问记忆和调用其他技能。自动运行时同样生效，请核对全部源码。"}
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
              确认后会保存并授权新版本，请重新自测和核验。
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
  const [review, setReview] = useState(false);
  const rules = state.data.rules.filter(
    (rule) =>
      rule.spec?.root && referencesSkill(rule.spec.root, new Set([skill.id])),
  );
  const detail = useQuery({
    queryKey: ["skill", skill.id, skill.hash],
    queryFn: () => api<Item>("skills/" + skill.id),
    enabled: skill.kindName === "program",
  });
  const {
    busy: saving,
    issue,
    submit,
    value,
    changed,
    setEdits,
  } = useSkillDraft(skill, detail.data);
  useEffect(() => setReview(false), [skill.id, skill.hash]);
  if (skill.kindName !== "program")
    return <small>说明型技能 · 供助手参考</small>;
  if (!detail.data) return <p>{detail.isError ? "读取技能失败" : "加载中…"}</p>;
  const source = detail.data;
  const files = parts.filter(([key]) => source[key]);
  const tabs = [...files.map(([, label]) => label), "样本", "运行记录"];
  const file = files.find(([, label]) => tab === label);
  function save() {
    return submit((saved) => {
      setEdits({});
      flash("已保存为版本 v" + saved.version + "，请重新授权、自测和核验");
      choose(saved.id);
    });
  }
  async function authorize() {
    if (!skill.executionGranted) {
      setReview(true);
      return;
    }
    await state.run("authorize", skill, {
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
        <span>{skill.executionGranted ? "已授权运行" : "待审阅"}</span>
      </div>
      {issue && <p role="alert">{issue}</p>}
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
              <small>保存为新版本后需重新授权、自测和核验。</small>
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
      <div className="skill-access">
        <p>{commandWarning} 授权后可使用当前聊天的工具。</p>
        <Button
          size="sm"
          variant="outline"
          disabled={state.busy}
          onClick={authorize}
        >
          {skill.executionGranted ? "撤销授权" : "审阅并授权运行"}
        </Button>
      </div>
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
          <SkillToolbar
            state={state}
            versions={versions}
            selected={selected}
            choose={choose}
          />
          <ConfigurationList {...state} key={selected.id} rows={[selected]}>
            <Inspect state={state} skill={selected} choose={choose} />
          </ConfigurationList>
        </div>
      )}
    </div>
  );
}
