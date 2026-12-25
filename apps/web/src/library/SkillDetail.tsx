import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Code2,
  FileCode2,
  FileText,
  Trash2,
} from "lucide-react";
import { api, flash, refresh, timestamp, type Item } from "../api/api";
import { keysForDomains, queryKeys } from "../api/queryKeys";
import { useAutomation } from "../api/queries";
import { type ConfigurationState } from "../settings/useConfiguration";
import { Button } from "../components/ui/button";
import { confirmChoice } from "../components/Decision";
import { referencesSkill } from "../../../../packages/behavior/skillReferences";
import { stateLabels } from "../../../../packages/contracts/labels";
import { SkillTrial } from "./SkillTrial";
import { SkillEditorDialog, skillParts } from "./SkillEditorDialog";

function SkillEvidence({ skill }: { skill: Item }) {
  const records = useQuery({
    queryKey: queryKeys.skillEvidence(skill.id, skill.revision),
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
              ? `自测 · ${row.ok ? "通过" : "失败"}`
              : row.trial
                ? "试运行"
                : "执行"}{" "}
            · {stateLabels[row.status] || (row.ok ? "通过" : "待核对")}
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
  skill,
  choose,
}: {
  state: ConfigurationState;
  skill: Item;
  choose: (id?: string) => void;
}) {
  const [review, setReview] = useState(false);
  const automation = useAutomation();
  const detail = useQuery({
    queryKey: queryKeys.skill(
      skill.id,
      skill.revision,
      skill.hash,
      skill.status,
      skill.activeVersion,
      skill.pendingVersion,
    ),
    queryFn: () => api<Item>("skills/" + skill.id),
  });
  const source = detail.data;
  const versions = [...((source?.versions ?? []) as Item[])].sort(
    (left, right) => Number(right.version) - Number(left.version),
  );
  const active = versions.find(
    (version) => Number(version.version) === Number(skill.activeVersion),
  );
  const pending = versions.find(
    (version) => Number(version.version) === Number(skill.pendingVersion),
  );
  const waiting =
    pending ??
    (skill.status === "proposed" &&
    active?.status === "proposed" &&
    Number(active.version) === Number(skill.activeVersion)
      ? active
      : undefined);
  const isProgram = skill.kindName === "program";
  const ready = !!skill.tested?.ok || !!active?.tested?.ok;
  const rules = (automation.data?.rules ?? []).filter(
    (rule) =>
      rule.spec?.root &&
      referencesSkill(rule.spec.root, new Set([skill.id])),
  );
  const files = source ? skillParts.filter(([key]) => source[key]) : [];
  const statusLabel =
    skill.status === "proposed"
      ? "待审核"
      : !skill.enabled
        ? "已停用"
        : stateLabels[skill.status] || skill.status;
  const statusAttr =
    skill.status === "proposed"
      ? "pending"
      : skill.enabled
        ? "active"
        : undefined;

  useEffect(() => setReview(false), [skill.id, skill.hash, skill.pendingVersion]);

  async function runAction(op: string, args?: Record<string, unknown>) {
    try {
      return await state.run(op, source ?? skill, args);
    } catch (error) {
      flash(error instanceof Error ? error.message : "操作失败");
      return undefined;
    }
  }

  async function remove() {
    const confirmed = await confirmChoice(
      `将删除技能「${skill.title}」及其全部版本，保留历史运行记录。删除后无法恢复。`,
      {
        title: `删除技能「${skill.title}」？`,
        accept: "确认删除",
        destructive: true,
      },
    );
    if (!confirmed) return;
    try {
      await state.run("delete", source ?? skill);
    } catch {
      void refresh(keysForDomains("automation", "learning", "skill", "skillEvidence"));
      return;
    }
    if (state.draft?.id === skill.id) state.edit(undefined);
    choose();
  }

  return (
    <article className="skill-detail" data-suo-slot="skill-detail">
      <header className="skill-header">
        <div className="skill-header-top">
          <div className="skill-title-group">
            <h2>{skill.title}</h2>
            <small data-suo-slot="row-status" data-status={statusAttr}>
              {statusLabel}
            </small>
            {pending && skill.activeVersion != null && (
              <small data-suo-slot="row-status" data-status="pending">
                有待审核版本
              </small>
            )}
          </div>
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
        <div className="skill-primary">
          {waiting ? (
            <Button
              disabled={state.busy}
              onClick={() => void runAction("approve")}
            >
              {skill.status === "proposed" ? "批准启用" : "批准更新"}
            </Button>
          ) : null}
          {skill.activeVersion != null && skill.status !== "proposed" && (
            <Button
              disabled={state.busy}
              variant={skill.enabled ? "outline" : "default"}
              onClick={() =>
                void runAction(skill.enabled ? "disable" : "enable")
              }
            >
              {skill.enabled ? "停用" : "启用"}
            </Button>
          )}
          {isProgram && source && (
            <Button
              disabled={state.busy}
              variant="ghost"
              onClick={() => setReview(true)}
            >
              <Code2 />
              查看源码
            </Button>
          )}
        </div>
        <small className="skill-status-note">
          {isProgram
            ? skill.tested?.ok
              ? "提交时已自测通过 · " + timestamp(skill.tested.time)
              : skill.tested
                ? "自测失败：" + (skill.tested.reason || "请检查测试和程序")
                : "程序技能提交时会自动运行自测。"
            : "说明型技能，供助手参考"}
        </small>
        {skill.tested?.reason && skill.tested?.ok === false && (
          <p className="skill-alert" role="alert">
            {skill.tested.reason}
          </p>
        )}
        {pending && (
          <p className="skill-muted">
            新版本等待审核，批准后才会替换当前版本。
          </p>
        )}
      </div>

      {source && (
        <div className="skill-sections">
          {isProgram && ready && (
            <SkillTrial
              state={state}
              skill={source}
              examples={source.examples}
            />
          )}
          {isProgram && (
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
          )}
          <details className="skill-fold">
            <summary>版本记录（{versions.length}）</summary>
            <div className="skill-version-list">
              {versions.length ? (
                versions.map((version) => (
                  <div className="skill-version-row" key={version.version}>
                    <span>
                      版本 {version.version} ·{" "}
                      {stateLabels[version.status] || version.status}
                      {version.version === skill.activeVersion
                        ? " · 当前"
                        : version.version === skill.pendingVersion
                          ? " · 待审核"
                          : ""}
                    </span>
                    <span>
                      <time dateTime={new Date(version.created).toISOString()}>
                        {timestamp(version.created)}
                      </time>
                      {version.version !== skill.activeVersion &&
                        version.status !== "proposed" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={state.busy}
                            onClick={() =>
                              void runAction("rollback", {
                                version: version.version,
                              })
                            }
                          >
                            恢复此版本
                          </Button>
                        )}
                    </span>
                  </div>
                ))
              ) : (
                <p className="skill-muted">暂无历史记录</p>
              )}
            </div>
          </details>
          {isProgram && (
            <details className="skill-fold">
              <summary>运行记录</summary>
              <SkillEvidence skill={skill} />
            </details>
          )}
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
        </div>
        <div className="skill-danger-actions">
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
        <SkillEditorDialog
          chat={state.chat.id}
          skill={skill}
          source={source}
          files={files}
          onClose={() => setReview(false)}
          onDone={() => setReview(false)}
        />
      )}
    </article>
  );
}
