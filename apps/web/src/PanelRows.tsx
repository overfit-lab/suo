import { EntryControls } from "./EntryControls";
import { TaskProgress } from "./TaskProgress";
import { useLayoutEffect, useRef } from "react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { askValue, confirmAction, confirmChoice } from "./components/Decision";
import { Download } from "lucide-react";
import { Button } from "./components/ui/button";
import { action, download, type Item, type ShellSnapshot } from "./api";
import { useLibrary, useWork } from "./queries";
import { turnLimitReached } from "../../../packages/contracts/policies.ts";
import { labelOf, stateLabels } from "../../../packages/contracts/labels.ts";
import { Reply } from "./Reply";
import { Values } from "./Values";
import { panelFields } from "./panelFields";
import { workspaceLevels } from "../../../packages/contracts/workspace.ts";
import { type PanelState } from "./usePanel";

function taskDirectory(data: ShellSnapshot, task: Item) {
  const access = workspaceLevels[task.access.workspace];
  if (task.temporaryWorkspace)
    return `项目目录 · 仅本次 · ${access} · ${task.temporaryWorkspace.directory}`;
  if (task.access.workspace === "none") return `工作区 · ${access}`;
  const project = data.projects.find(
    (project) =>
      project.id === task.projectId &&
      project.binding &&
      project.binding === task.binding,
  );
  return project ? `${project.title} · ${access}` : "工作区 · 授权已失效";
}

export function PanelRows({
  work,
  chat,
  data,
  go,
  panel,
  edit,
  done,
  rows,
  title,
  time,
  agent,
  workers,
}: PanelState) {
  const target = useRef<HTMLElement>(null);
  const workData = useWork(panel === "任务").data;
  const libraryData = useLibrary(panel === "任务").data;
  const tasks = workData?.tasks ?? [];
  const attempts = workData?.attempts ?? [];
  const files = libraryData?.files ?? [];
  useLayoutEffect(() => {
    target.current?.scrollIntoView({ block: "center" });
  }, [work.item]);
  return (
    <>
      {rows.map((row) => {
        const args = { id: row.id, expectedRevision: row.revision };
        const control = (operation: string, note?: string) =>
          action(row.chat, "task.control", {
            ...args,
            operation,
            note,
          });
        return (
          <section
            key={row.id + String(row.at ?? "")}
            aria-label={row.title}
            ref={work.item === row.id ? target : undefined}
            data-selected={work.item === row.id}
          >
            <div className="row">
              <strong>{row.title}</strong>
              <small
                data-suo-slot="row-status"
                data-status={row.status || undefined}
              >
                {panel === "日程"
                  ? (
                      {
                        deleted: "已删除",
                        active: "待提醒",
                        done: "已结束",
                      } as Record<string, string>
                    )[row.status]
                  : stateLabels[row.status] || ""}
              </small>
            </div>
            <small>
              {row.chat && title(row.chat) + " · "}
              {time(row.at || row.created)}
              {row.until ? ` – ${time(row.until)}` : ""}{" "}
              {panel === "日程" && (row.by === "owner" ? " · 我" : " · 助手")}{" "}
              {panel === "日程" && row.scheduleKind === "task" && " · 拉起助手执行"}{" "}
              {row.backend && labelOf(row.backend)}{" "}
              {row.repeat &&
                (
                  {
                    daily: "每天",
                    weekly: "每周",
                    weekdays: "工作日",
                  } as Record<string, string>
                )[row.repeat]}
            </small>
            {row.note && <p>{row.note}</p>}
            {row.outcome && <p>本次结果 · {row.outcome}</p>}
            {panelFields(panel, row).map(({ key, value, markdown }) =>
              markdown ? (
                <Reply key={key} text={String(value)} />
              ) : (
                <Values key={key} value={value} />
              ),
            )}
            {panel === "任务" && (
              <Collapsible defaultOpen={work.item === row.id}>
                <CollapsibleTrigger>
                  任务详情
                  {row.attempt > 1 && ` · 第 ${row.attempt} 次执行`}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <TaskProgress task={row} data={data} />
                  <Reply text={row.goal} />
                  <p>联网查阅 · {row.access.web ? "允许" : "未授权"}</p>
                  <p>
                    {taskDirectory(data, row)}
                    {row.copy ? " · 隔离副本" : ""}
                  </p>
                  {row.copy && <p>{row.copy.directory}</p>}
                  {row.spent && (
                    <p>
                      模型调用 · {row.spent.calls}
                      {row.budget?.calls ? ` / ${row.budget.calls}` : ""} 次
                    </p>
                  )}
                  {row.parentTask && (
                    <p>
                      父任务 ·{" "}
                      {tasks.find((t) => t.id === row.parentTask)?.title}
                    </p>
                  )}
                  {[...row.files, ...(row.artifacts || [])].map(
                    (file: string) => (
                      <a
                        key={file}
                        className="attachment"
                        href={download(file)}
                      >
                        <Download />
                        {files.find((item) => item.id === file)?.title ||
                          "下载"}
                      </a>
                    ),
                  )}
                  {attempts
                    .filter((item: Item) => item.taskId === row.id)
                    .map((item: Item) => (
                      <p key={item.id}>
                        {time(item.created)} · {labelOf(item.backend)} ·{" "}
                        {stateLabels[item.status] || "已记录"}
                      </p>
                    ))}
                  {row.source && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => go(row.chat, row.source)}
                    >
                      回到请求
                    </Button>
                  )}
                </CollapsibleContent>
              </Collapsible>
            )}
            <div className="actions">
              {panel === "任务" && (
                <>
                  {["queued", "running"].includes(row.status) &&
                    !row.temporaryWorkspace && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          const note = await askValue(
                            `向「${row.title}」补充要求`,
                            "",
                          );
                          if (note?.trim()) await control("send", note);
                        }}
                      >
                        补充要求
                      </Button>
                    )}
                  {[
                    "pending_dispatch",
                    "waiting_input",
                    "needs_review",
                  ].includes(row.status) && (
                    <Button size="sm" onClick={() => control("complete")}>
                      确认完成
                    </Button>
                  )}
                  {[
                    "pending_dispatch",
                    "waiting_input",
                    "failed",
                    "blocked",
                  ].includes(row.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const backend =
                          row.chat === chat.id &&
                          workers.includes(agent) &&
                          row.backend !== agent &&
                          (await confirmChoice(
                            "改用当前聊天的 " + labelOf(agent) + " 执行？",
                            { dismiss: "沿用原设置", accept: "切换" },
                          ))
                            ? agent
                            : row.backend;
                        const note = await askValue(
                          "交给 " + labelOf(backend) + " 处理，可补充说明",
                          "",
                        );
                        if (note !== null)
                          void action(row.chat, "task.control", {
                            ...args,
                            operation: "start",
                            backend,
                            note,
                          });
                      }}
                    >
                      交给助手
                    </Button>
                  )}
                  {turnLimitReached(row.status, row.budget) && (
                    <Button size="sm" onClick={() => control("continue")}>
                      继续执行
                    </Button>
                  )}
                  {row.status === "needs_review" && row.checkpoint && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        confirmAction(
                          "已核对完成的操作，继续执行剩余步骤？",
                          () =>
                            action(row.chat, "task.control", {
                              ...args,
                              operation: "resume",
                              confirmed: true,
                            }),
                        )
                      }
                    >
                      核对后继续
                    </Button>
                  )}
                  {!done && row.status !== "needs_review" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => control("cancel")}
                    >
                      取消任务
                    </Button>
                  )}
                  {data.chats.some((chat) => chat.id === row.targetChat) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => go(row.targetChat)}
                    >
                      查看执行
                    </Button>
                  )}
                </>
              )}
              {panel === "日程" && <EntryControls row={row} />}
              {panel === "已归档" && (
                <Button
                  size="sm"
                  onClick={async () => {
                    await edit({ archived: false }, row);
                    go(row.id);
                  }}
                >
                  恢复并打开
                </Button>
              )}
              {panel === "文件" && (
                <a href={download(row.id)} className="attachment">
                  <Download />
                  下载
                </a>
              )}
            </div>
          </section>
        );
      })}
    </>
  );
}
