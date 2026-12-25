import { EntryControls } from "../tree/EntryControls";
import { TaskProgress } from "../chat/TaskProgress";
import { useLayoutEffect, useRef } from "react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "../components/ui/collapsible";
import { askValue, confirmAction, confirmChoice } from "../components/Decision";
import { Download } from "lucide-react";
import { Button } from "../components/ui/button";
import { action, download, type Item, type ShellSnapshot } from "../api/api";
import { useLibrary, useWork } from "../api/queries";
import { workspaceModeLabels } from "../../../../packages/contracts/conversation.ts";
import { turnLimitReached } from "../../../../packages/contracts/policies.ts";
import { labelOf, stateLabels } from "../../../../packages/contracts/labels.ts";
import { Reply } from "../chat/Reply";
import { Values } from "../shared/Values";
import { panelFields } from "./panelFields";
import { workspaceLevels } from "../../../../packages/contracts/workspace.ts";
import { type PanelState } from "./usePanel";

function taskDirectory(data: ShellSnapshot, task: Item) {
  const level = task.capability?.workspace ?? "none";
  const access = workspaceLevels[level] ?? level;
  if (task.workspaceMode === "temp") return `临时工作区 · ${access}`;
  const project = data.projects.find(
    (project) =>
      project.id === task.projectId &&
      project.binding &&
      project.binding === task.binding,
  );
  if (!project) return `项目 · 授权已失效 · ${access}`;
  const mode =
    task.workspaceMode === "isolated"
      ? workspaceModeLabels.isolated
      : workspaceModeLabels.shared;
  return `${project.title} · ${mode} · ${access}`;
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
  group,
  chatTitle,
  time,
  agent,
  workers,
}: PanelState) {
  const target = useRef<HTMLElement>(null);
  const workData = useWork(panel === "tasks").data;
  const libraryData = useLibrary(panel === "tasks").data;
  const tasks = workData?.tasks ?? [];
  const attempts = workData?.attempts ?? [];
  const files = libraryData?.files ?? [];
  useLayoutEffect(() => {
    target.current?.scrollIntoView({ block: "center" });
  }, [work.item]);
  return (
    <>
      {rows.map((row) => {
        const schedule =
          panel === "calendar"
            ? group.calendar.find((item) => item.id === row.id)
            : undefined;
        const editRow = schedule
          ? {
              ...row,
              ...schedule,
              at: row.at ?? schedule.at,
              status: row.status,
            }
          : row;
        const args = { id: row.id, expectedRevision: row.revision };
        const control = (operation: string, note?: string) =>
          action(row.conversationId, "task.control", {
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
                {panel === "calendar"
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
              {row.conversationId && chatTitle(row.conversationId) + " · "}
              {time(row.at || row.created)}
              {row.until
                ? row.kind === "schedule"
                  ? ` · 截止 ${time(row.until)}`
                  : ` – ${time(row.until)}`
                : ""}{" "}
              {panel === "calendar" &&
                (row.by === "owner" ? " · 我" : " · 助手")}
              {panel === "calendar" &&
                row.scheduleKind === "task" &&
                " · 拉起助手执行"}{" "}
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
            {panel === "tasks" && (
              <Collapsible defaultOpen={work.item === row.id}>
                <CollapsibleTrigger>
                  任务详情
                  {row.attempt > 1 && ` · 第 ${row.attempt} 次执行`}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <TaskProgress task={row} data={data} />
                  <Reply text={row.goal} />
                  <p>联网查阅 · {row.capability?.web ? "允许" : "未授权"}</p>
                  {row.executor === "worker" && (
                    <p>{taskDirectory(data, row)}</p>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      go(row.lastConversationId ?? row.conversationId)
                    }
                  >
                    打开对话
                  </Button>
                  {row.spent && (
                    <p>
                      模型调用 · {row.spent.calls}
                      {row.budget?.calls ? ` / ${row.budget.calls}` : ""} 次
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
                  {row.origin?.type === "conversation" &&
                    row.origin.messageId && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          go(row.origin.conversationId, row.origin.messageId)
                        }
                      >
                        回到请求
                      </Button>
                    )}
                </CollapsibleContent>
              </Collapsible>
            )}
            <div className="actions">
              {panel === "tasks" && (
                <>
                  {["queued", "running"].includes(row.status) &&
                    row.workspaceMode !== "temp" && (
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
                          row.conversationId === chat.id &&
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
                          void action(row.conversationId, "task.control", {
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
                            action(row.conversationId, "task.control", {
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
                </>
              )}
              {panel === "calendar" && <EntryControls row={editRow} />}
              {panel === "archive" && (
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
              {panel === "files" && (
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
