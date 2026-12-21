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
  ["failed", "blocked", "denied", "rejected", "needs_review"].includes(
    status,
  ) ||
  receipt?.process === "failed" ||
  !!receipt?.exitCode;
function result(
  step: ActivityStep,
  resources: { id: string; title: string; status?: string }[],
) {
  const { receipt: r, status } = step;
  const state = stateLabels[status] || "待核对";
  if (!r) return state;
  if (r.exitCode != null)
    return r.exitCode === 0 ? "执行成功" : `命令退出，状态码 ${r.exitCode}`;
  if (r.process) return stateLabels[r.process] || state;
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
    if (resource)
      return (
        resource.title +
        " · " +
        ((resource.status && stateLabels[resource.status]) || state)
      );
  }
  return state;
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
  const [now, tick] = useState(Date.now);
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
            return (
              <li key={step.id} data-failed={failed(step)}>
                <Icon className={Icon === LoaderCircle ? "animate-spin" : ""} />
                <div>
                  <strong>{nameOf(step)}</strong>
                  {step.subject && <bdi>{step.subject} · </bdi>}
                  <span>
                    {running && pending ? "等待确认" : result(step, resources)}
                    {step.repeated ? ` · 已连续尝试 ${step.repeated} 次` : ""}
                  </span>
                </div>
                <time>
                  {duration((running ? now : step.updated) - step.created)}
                </time>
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
