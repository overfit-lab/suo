import { useEffect, useState } from "react";
import {
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  LoaderCircle,
} from "lucide-react";
import type {
  Activity,
  ActivityStep,
} from "../../../packages/contracts/activity";
import { isOperationId } from "../../../packages/contracts/behavior";
import { newInputTokens } from "../../../packages/contracts/policies";
import { stateLabels } from "../../../packages/contracts/labels";
import { operationNames } from "./treeNames";
import type { ShellSnapshot } from "./api";
import { useAutomation, useCalendar, useLibrary, useWork } from "./queries";
import { Button } from "./components/ui/button";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "./components/ui/popover";
import "./activity.css";

const nativeNames = new Map(
  Object.entries({
    read: operationNames.read,
    edit: operationNames.edit,
    delete: "删除文件",
    move: "移动文件",
    search: "检索资料",
    execute: operationNames.bash,
    fetch: operationNames.web_fetch,
    switch_mode: "切换工作模式",
  }),
);
const nameOf = (item: ActivityStep) =>
  item.native
    ? nativeNames.get(item.title) || "助手操作"
    : isOperationId(item.title)
      ? operationNames[item.title]
      : "调用已连接的应用";
function duration(ms: number) {
  if (ms < 100) return "少于 0.1 秒";
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " 秒";
  return (
    Math.floor(ms / 60000) + " 分 " + Math.floor((ms % 60000) / 1000) + " 秒"
  );
}
const failed = ({ receipt, status }: ActivityStep) =>
  ["failed", "blocked", "denied", "rejected", "expired", "needs_review"].includes(
    status,
  ) ||
  receipt?.process === "failed" ||
  !!receipt?.exitCode;
const errorReasons: Record<string, string> = {
  "Approval expired": "审批已超时",
  "Operation was not authorized": "未获得批准",
  "Modify the target project from a chat in that project":
    "请在目标项目对应的聊天中操作该项目",
  "Complete login yourself": "登录操作需由你亲自完成",
  "Only reading and queries are allowed": "当前模式仅允许读取与查询",
  "The current workspace is read-only": "当前工作区为只读",
  "This program is disabled for the project": "该程序在当前项目中已停用",
  "Behavior tree denied this permission request": "安全规则已禁止此权限请求",
  "Credential access requires the owner to start the request":
    "访问凭据文件需由你直接发起",
  "Check the project proactive policy": "当前项目的主动执行策略不允许此操作",
  "Ask the owner to start project operations": "此操作需由你直接发起",
};
function reasonOf(error?: string) {
  if (!error) return;
  return errorReasons[error] ?? error;
}
function result(
  step: ActivityStep,
  resources: { id: string; title: string; status?: string }[],
) {
  const { receipt: r, status } = step;
  const state = stateLabels[status] || "待核对";
  const withReason = () => {
    const reason = reasonOf(step.error);
    const text = reason && reason !== state ? `${state} · ${reason}` : state;
    return text === "已完成" ? undefined : text;
  };
  if (!r) return withReason();
  if (r.exitCode != null)
    return r.exitCode === 0 ? undefined : `命令退出，状态码 ${r.exitCode}`;
  if (r.process) {
    const label = stateLabels[r.process] || state;
    return label === "已完成" ? undefined : label;
  }
  if (r.bytes != null) return `写入 ${r.bytes.toLocaleString()} 字节`;
  if (r.characters != null)
    return (
      `读取 ${r.characters.toLocaleString()} 个字符` +
      (r.more ? "，还有后续内容" : "")
    );
  if (r.count != null)
    return (
      (step.title.endsWith("_search") ? "找到 " : "共 ") +
      r.count +
      " 条" +
      (r.more ? "，还有更多" : "")
    );
  if (r.id) {
    const resource = resources.find((item) => item.id === r.id);
    if (resource) {
      const label = (resource.status && stateLabels[resource.status]) || state;
      return label === "已完成"
        ? resource.title
        : resource.title + " · " + label;
    }
  }
  return withReason();
}
export function Usage({ usage }: { usage: Activity["usage"] }) {
  if (!usage?.reported) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="查看用量"
          title="查看用量"
        >
          <ChartNoAxesColumn />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="usage-info" align="start">
        <strong>本次回复用量</strong>
        <dl>
          {[
            ["新增输入", newInputTokens(usage)],
            ["缓存读取", usage.cacheRead],
            ["输出", usage.output],
          ].map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value.toLocaleString()} 词元</dd>
            </div>
          ))}
        </dl>
        {usage.cost > 0 && (
          <div>
            {usage.cost < 0.0001
              ? "费用低于 $0.0001"
              : `费用约 $${usage.cost.toFixed(4)}`}
          </div>
        )}
        {usage.summaryRequests > 0 && (
          <small>包含 {usage.summaryRequests} 次摘要请求</small>
        )}
      </PopoverContent>
    </Popover>
  );
}
export function Progress({
  activity,
  live = false,
  streaming = false,
  pending,
}: {
  activity?: Activity;
  data: ShellSnapshot;
  live?: boolean;
  streaming?: boolean;
  pending?: string;
}) {
  const [expanded, toggle] = useState(live);
  const [all, reveal] = useState(false);
  const [commands, setCommands] = useState<Set<string>>(new Set());
  const [now, tick] = useState(Date.now);
  const toggleCommand = (id: string) =>
    setCommands((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const steps = activity?.steps ?? [];
  const hasReceiptId = steps.some((step) => Boolean(step.receipt?.id));
  const library = useLibrary(expanded && hasReceiptId).data;
  const work = useWork(expanded && hasReceiptId).data;
  const calendar = useCalendar(expanded && hasReceiptId).data;
  const automation = useAutomation(expanded && hasReceiptId).data;
  const resources = [
    ...(library?.files ?? []),
    ...(work?.tasks ?? []),
    ...(calendar?.schedules ?? []),
    ...(automation?.rules ?? []),
  ];
  const usage = activity?.usage;
  const active = steps.filter((s) => s.status === "running");
  const problems = steps.filter(failed).length;
  const plan = activity?.plan ?? [];
  const next = plan.find((p) => p.status === "in_progress");
  const details = steps.length > 0 || !!usage?.compactions || plan.length > 0;
  if (!details && (!live || streaming) && !pending) return null;
  const time = activity
    ? duration((live ? now : activity.updated) - activity.created)
    : "";
  const current = pending
    ? "等待确认 · " + pending
    : active.length
      ? `正在${nameOf(active[0])}${active.length > 1 ? `等 ${active.length} 项操作` : ""}`
      : next
        ? next.text
        : streaming
          ? "正在回复"
          : steps.length
            ? "正在整理结果"
            : "正在准备回复";
  const done = steps.length
    ? steps.length === 1
      ? nameOf(steps[0])
      : `查看 ${steps.length} 步操作`
    : plan.length
      ? "查看执行计划"
      : "已整理聊天记录";
  const label = live
    ? current
    : done + (problems ? ` · ${problems} 步未成功` : "");
  const short = live && !all && steps.length > 4;
  const summary = (
    <>
      {live &&
        (pending ? <Clock3 /> : <LoaderCircle className="animate-spin" />)}
      <span>{label}</span>
      {time && <time>{time}</time>}
      {details && <ChevronDown className="disclosure" />}
    </>
  );
  return (
    <div className="activity" data-live={live}>
      {details ? (
        <Button
          variant="plain"
          size="plain"
          type="button"
          className="activity-summary"
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {summary}
        </Button>
      ) : (
        <div className="activity-summary" role="status">
          {summary}
        </div>
      )}
      {expanded && plan.length > 0 && (
        <ol aria-label="执行计划">
          {plan.map(({ text, status }, i) => {
            const Icon =
              status === "completed"
                ? Check
                : status === "in_progress" && live
                  ? LoaderCircle
                  : Clock3;
            return (
              <li key={i}>
                <Icon className={Icon === LoaderCircle ? "animate-spin" : ""} />
                <div>{text}</div>
                <small>
                  {status === "completed"
                    ? "已完成"
                    : live
                      ? status === "in_progress"
                        ? "进行中"
                        : "待开始"
                      : "待确认"}
                </small>
              </li>
            );
          })}
        </ol>
      )}
      {expanded && (steps.length > 0 || !!usage?.compactions) && (
        <ol aria-label="操作进度">
          {short && (
            <li>
              <Button
                variant="plain"
                size="plain"
                className="previous-steps"
                onClick={() => reveal(true)}
              >
                展开前 {steps.length - 4} 步
              </Button>
            </li>
          )}
          {steps.slice(short ? -4 : 0).map((step) => {
            const running = live && step.status === "running";
            const Icon = failed(step)
              ? CircleAlert
              : running
                ? pending
                  ? Clock3
                  : LoaderCircle
                : step.status === "completed"
                  ? Check
                  : Clock3;
            const command =
              step.title === "bash" || step.title === "powershell" || step.title === "execute"
                ? (step.command ?? step.subject)
                : undefined;
            const open = !!command && commands.has(step.id);
            const time = duration(
              (running ? now : step.updated) - step.created,
            );
            const detail = [
              running && pending ? "等待确认" : result(step, resources),
              step.repeated ? `已连续尝试 ${step.repeated} 次` : "",
            ]
              .filter(Boolean)
              .join(" · ");
            const failure = command && failed(step) ? detail : "";
            const rowDetail = failure ? "" : detail;
            const row = (
              <>
                <Icon className={Icon === LoaderCircle ? "animate-spin" : ""} />
                <div className="activity-step-text">
                  <strong>{nameOf(step)}</strong>
                  {step.subject && (
                    <bdi>
                      {step.subject}
                      {rowDetail ? " · " : ""}
                    </bdi>
                  )}
                  {rowDetail && <span>{rowDetail}</span>}
                </div>
              </>
            );
            return (
              <li key={step.id} className="activity-step" data-failed={failed(step)}>
                {command ? (
                  <button
                    type="button"
                    className="activity-step-row"
                    aria-expanded={open}
                    onClick={() => toggleCommand(step.id)}
                  >
                    {row}
                    <ChevronDown className="disclosure" aria-hidden />
                  </button>
                ) : (
                  <div className="activity-step-row">{row}</div>
                )}
                {open && (
                  <div className="activity-command">
                    <div className="activity-command-meta">
                      <span>执行时间</span>
                      <time>{time}</time>
                    </div>
                    {failure && (
                      <div className="activity-command-error">{failure}</div>
                    )}
                    <pre aria-label="具体命令">{command}</pre>
                  </div>
                )}
              </li>
            );
          })}
          {!!usage?.compactions && (
            <li>
              <Check />
              <div>
                已整理聊天记录 {usage.compactions} 次
                {usage.recoveries > 0 && ` · 自动恢复 ${usage.recoveries} 次`}
              </div>
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
