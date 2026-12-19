import { TaskProgress } from "./TaskProgress";
import { useLayoutEffect, useRef } from "react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { askValue, confirmAction, confirmChoice } from "./components/Decision";
import { Download, Folder, Server } from "lucide-react";
import { Button } from "./components/ui/button";
import { action, download, type Item, type Snapshot } from "./api";
import { labelOf, stateLabels } from "../../../packages/contracts/labels.ts";
import { Reply } from "./Reply";
import { Values } from "./Values";
import { panelFields } from "./panelFields";
import {
  sshLabel,
  workspaceLevels,
} from "../../../packages/contracts/workspace.ts";
import { type PanelState } from "./usePanel";

function taskDirectory(data: Snapshot, task: Item) {
  const access = workspaceLevels[task.access.workspace];
  if (task.workspaceRequest) return "项目目录 · 等待授权";
  if (task.temporaryWorkspace)
    return `项目目录 · 仅本次 · ${access} · ${task.temporaryWorkspace.directory}`;
  if (task.access.workspace === "none") return `工作区 · ${access}`;
  if (task.binding === data.workspaceBinding) return `默认工作区 · ${access}`;
  return data.projects.some(
    (project) =>
      project.id === task.projectId &&
      project.binding &&
      project.binding === task.binding,
  )
    ? `项目目录 · ${access}`
    : "工作区 · 授权已失效";
}

export function PanelRows({
  work,
  chat,
  data,
  go,
  panel,
  edit,
  show,
  done,
  rows,
  title,
  time,
  agent,
  workers,
}: PanelState) {
  const target = useRef<HTMLElement>(null);
  const inProject = data.projects.some(
    (p) => p.binding && p.projectChat === chat.id,
  );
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
            key={row.id}
            aria-label={row.title}
            ref={work.item === row.id ? target : undefined}
            data-selected={work.item === row.id}
          >
            {panel === "项目" && (
              <header>
                {row.workspaceKind === "ssh" ? <Server /> : <Folder />}
                <small>
                  {row.workspaceKind === "ssh" ? "SSH 主机" : "本地目录"} ·{" "}
                  {row.directory ? "已绑定" : "待绑定"}
                </small>
                {chat.projectId === row.id && <span>当前聊天</span>}
              </header>
            )}
            <div className="row">
              <strong>{row.title}</strong>
              <small>{stateLabels[row.status] || ""}</small>
            </div>
            <small>
              {row.chat && title(row.chat) + " · "}
              {time(row.at || row.created)}{" "}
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
                  <p>{taskDirectory(data, row)}</p>
                  {[...row.files, ...(row.artifacts || [])].map(
                    (file: string) => (
                      <a
                        key={file}
                        className="attachment"
                        href={download(file)}
                      >
                        <Download />
                        {data.files.find((item) => item.id === file)?.title ||
                          "下载"}
                      </a>
                    ),
                  )}
                  {data.attempts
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
              {panel === "话题" && (
                <Button
                  size="sm"
                  onClick={async () => {
                    await edit({ focus: row.id, fixed: true });
                    show("");
                  }}
                >
                  {chat.fixed && chat.focus === row.id
                    ? "已固定"
                    : "切换并固定"}
                </Button>
              )}
              {panel === "任务" && (
                <>
                  {["queued", "running"].includes(row.status) &&
                    !row.temporaryWorkspace &&
                    !row.workspaceRequest && (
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
                          row.relation !== "project" &&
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
                      {row.relation === "project" ? "打开项目对话" : "查看执行"}
                    </Button>
                  )}
                </>
              )}
              {panel === "项目" && (
                <>
                  {row.workspaceKind === "ssh" && (
                    <p>
                      SSH 主机 ·{" "}
                      <bdi>
                        {sshLabel({
                          target: row.target,
                          port: row.port,
                          ...(row.user ? { user: row.user } : {}),
                          folder: row.folder,
                        })}
                      </bdi>
                    </p>
                  )}
                  {row.binding && row.projectChat && (
                    <Button size="sm" onClick={() => go(row.projectChat)}>
                      打开项目对话
                    </Button>
                  )}
                  {!inProject && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        edit({
                          projectId: chat.projectId === row.id ? null : row.id,
                        })
                      }
                    >
                      {chat.projectId === row.id ? "解除关联" : "关联当前聊天"}
                    </Button>
                  )}
                  {!row.directory && row.workspaceKind === "ssh" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        action(chat.id, "project.bind", {
                          ...args,
                          confirmed: true,
                        })
                      }
                    >
                      绑定 SSH 工作区
                    </Button>
                  )}
                  {!row.directory && row.workspaceKind !== "ssh" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const directory = await askValue("绑定项目目录", "", {
                          message:
                            "输入本机绝对路径。主对话和关联聊天可查阅项目，修改由项目对话处理。",
                          accept: "绑定",
                        });
                        if (directory)
                          await action(chat.id, "project.bind", {
                            ...args,
                            directory,
                            confirmed: true,
                          });
                      }}
                    >
                      绑定目录
                    </Button>
                  )}
                  {row.directory && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        confirmAction("解除绑定并撤销项目目录授权？", () =>
                          action(chat.id, "project.unbind", args),
                        )
                      }
                    >
                      解除绑定
                    </Button>
                  )}
                </>
              )}

              {panel === "日程" && !done && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => action(row.chat, "schedule.cancel", args)}
                >
                  取消提醒
                </Button>
              )}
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
