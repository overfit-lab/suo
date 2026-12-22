import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Code2,
  FileCode2,
  FileText,
  Play,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import { api, refresh, timestamp, type Item } from "./api";
import { useAutomation } from "./queries";
import { type ConfigurationState } from "./useConfiguration";
import { Button } from "./components/ui/button";
import { askValue, confirmChoice } from "./components/Decision";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";
import { referencesSkill } from "../../../packages/behavior/skillReferences";
import { stateLabels } from "../../../packages/contracts/labels";
import { SkillTrial } from "./SkillTrial";
import { SkillAuthorizeDialog, skillParts } from "./SkillAuthorizeDialog";

function SkillEvidence({ skill }: { skill: Item }) {
  const records = useQuery({
    queryKey: ["skillEvidence", skill.id, skill.revision],
    queryFn: () => api<Item[]>("skills/" + skill.id + "/evidence"),
  });
  if (!records.data)
    return (
      <p className="skill-muted">
        {records.isError ? "读取记录失败" : "加载中…"}
      </p>
    );
  if (!records.data.length)
    return <p className="skill-muted">暂无运行记录</p>;
  return (
    <div className="skill-evidence-list">
      {records.data.map((row) => (
        <div className="skill-evidence-row" key={row.id}>
          <span>
            {row.kind === "skillTest"
              ? "自测"
              : row.trial
                ? "试运行"
                : "执行"}{" "}
            ·{" "}
            {row.kind === "skillTest"
              ? row.ok
                ? "通过"
                : "失败"
              : stateLabels[row.status] || "待核对"}
          </span>
          <time dateTime={new Date(row.created).toISOString()}>
            {timestamp(row.created)}
          </time>
        </div>
      ))}
    </div>
  );
}

export function SkillDetail({
  state,
  versions,
  skill,
  choose,
}: {
  state: ConfigurationState;
  versions: Item[];
  skill: Item;
  choose: (id?: string) => void;
}) {
  const [review, setReview] = useState(false);
  const latest = versions[0];
  const isProgram = skill.kindName === "program";
  const ready = !!skill.tested?.ok;
  const granted = !!skill.executionGranted;
  const automation = useAutomation();
  const rules = (automation.data?.rules ?? []).filter(
    (rule) =>
      rule.spec?.root &&
      referencesSkill(rule.spec.root, new Set([skill.skillId, skill.id])),
  );
  const detail = useQuery({
    queryKey: ["skill", skill.id, skill.hash],
    queryFn: () => api<Item>("skills/" + skill.id),
    enabled: isProgram,
  });

  useEffect(() => setReview(false), [skill.id, skill.hash]);

  async function remove() {
    const confirmed = await confirmChoice(
      `将删除该技能的全部 ${versions.length} 个版本，保留历史执行记录。删除后无法恢复。`,
      {
        title: `删除技能「${latest.title}」？`,
        accept: "确认删除",
        destructive: true,
      },
    );
    if (!confirmed) return;
    try {
      await state.run("delete", latest);
    } catch {
      refresh();
      return;
    }
    if (versions.some((row) => row.id === state.draft?.id))
      state.edit(undefined);
    choose();
  }

  const statusLabel = skill.enabled
    ? "已启用"
    : isProgram && !granted
      ? "待授权"
      : "未启用";
  const statusAttr = skill.enabled
    ? "active"
    : skill.error
      ? "failed"
      : undefined;
  const source = detail.data;
  const files = source ? skillParts.filter(([key]) => source[key]) : [];

  return (
    <article className="skill-detail" data-suo-slot="skill-detail">
      <header className="skill-header">
        <div className="skill-header-top">
          <div className="skill-title-group">
            <h2>{skill.title}</h2>
            <small data-suo-slot="row-status" data-status={statusAttr}>
              {statusLabel}
            </small>
          </div>
          <Select value={skill.id} disabled={state.busy} onValueChange={choose}>
            <SelectTrigger aria-label="技能版本" className="skill-version-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versions.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  版本 {item.version} · {item.enabled ? "已启用" : "未启用"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="skill-meta">
          <span className="skill-kind">
            {isProgram ? <FileCode2 /> : <FileText />}
            {isProgram ? "程序技能" : "说明技能"}
          </span>
          <span>·</span>
          <time dateTime={new Date(skill.updated).toISOString()}>
            更新于 {timestamp(skill.updated)}
          </time>
        </div>
        {(skill.description || skill.error) && (
          <p className="skill-description">
            {state.advanced
              ? skill.error || skill.description
              : skill.error
                ? "处理时遇到问题，请检查配置。"
                : skill.description}
          </p>
        )}
      </header>

      <div className="skill-action-bar">
        {isProgram ? (
          !detail.data ? (
            <p className="skill-muted">
              {detail.isError ? "读取技能失败" : "加载中…"}
            </p>
          ) : (
            <>
              <div className="skill-primary">
                {!granted ? (
                  <Button
                    disabled={state.busy}
                    onClick={() => setReview(true)}
                  >
                    <ShieldCheck />
                    审阅并授权运行
                  </Button>
                ) : (
                  <>
                    <Button
                      disabled={state.busy || (!ready && !skill.enabled)}
                      variant={skill.enabled ? "outline" : "default"}
                      onClick={() =>
                        state.run(skill.enabled ? "disable" : "enable", skill)
                      }
                    >
                      {skill.enabled ? "停用" : "启用"}
                    </Button>
                    <Button
                      disabled={state.busy}
                      variant={ready ? "outline" : "default"}
                      onClick={() => state.run("test", skill)}
                    >
                      <Play />
                      {ready ? "重新自测" : "自测"}
                    </Button>
                    <Button
                      disabled={state.busy}
                      variant="ghost"
                      onClick={() => setReview(true)}
                    >
                      <Code2 />
                      查看源码
                    </Button>
                  </>
                )}
              </div>
              <small className="skill-status-note">
                {!granted
                  ? "请先审阅程序、测试和检查器。"
                  : ready
                    ? "自测通过 · " + timestamp(skill.tested.time)
                    : skill.tested
                      ? "自测失败，请检查源码后重试。"
                      : "已授权，通过自测后即可启用。"}
              </small>
              {skill.tested?.reason && (
                <p className="skill-alert" role="alert">
                  {skill.tested.reason}
                </p>
              )}
            </>
          )
        ) : (
          <div className="skill-primary">
            <Button
              disabled={state.busy}
              variant={skill.enabled ? "outline" : "default"}
              onClick={() =>
                state.run(skill.enabled ? "disable" : "enable", skill)
              }
            >
              {skill.enabled ? "停用" : "启用"}
            </Button>
            <small className="skill-status-note">说明型技能，供助手参考</small>
          </div>
        )}
      </div>

      {isProgram && source && (
        <div className="skill-sections">
          {granted && ready && (
            <SkillTrial
              state={state}
              skill={skill}
              examples={source.examples}
            />
          )}
          <details className="skill-fold">
            <summary>关联规则（{rules.length}）</summary>
            {rules.length ? (
              <div className="skill-rule-list">
                {rules.map((rule) => (
                  <div className="skill-rule-row" key={rule.id}>
                    <span>{rule.title}</span>
                    {!rule.enabled && <small>已停用</small>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="skill-muted">尚未关联规则</p>
            )}
          </details>
          <details className="skill-fold">
            <summary>运行记录</summary>
            <SkillEvidence skill={skill} />
          </details>
        </div>
      )}

      <footer className="skill-footer">
        <div className="skill-footer-extra">
          {state.advanced && (
            <Button
              size="sm"
              variant="outline"
              disabled={state.busy}
              onClick={() => state.open(skill)}
            >
              查看与编辑
            </Button>
          )}
          {state.advanced && skill.version > 1 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={state.busy}
              onClick={async () => {
                const version = Number(
                  await askValue("恢复到版本", String(skill.version - 1), {
                    accept: "恢复",
                  }),
                );
                if (version) void state.run("rollback", skill, { version });
              }}
            >
              回滚
            </Button>
          )}
        </div>
        <div className="skill-danger-actions">
          {isProgram && granted && (
            <Button
              size="sm"
              variant="ghost"
              className="red"
              disabled={state.busy}
              onClick={() =>
                state.run("authorize", skill, {
                  confirmed: true,
                  hash: skill.hash,
                  revoke: true,
                })
              }
            >
              <ShieldOff />
              撤销授权
            </Button>
          )}
          <Button
            className="red"
            variant="ghost"
            size="sm"
            disabled={state.busy}
            onClick={remove}
          >
            <Trash2 />
            删除技能
          </Button>
        </div>
      </footer>

      {review && source && (
        <SkillAuthorizeDialog
          chat={state.chat.id}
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
    </article>
  );
}
