import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { askValue, confirmAction, confirmChoice } from "./components/Decision";
import { Download } from "lucide-react";
import { Button } from "./components/ui/button";
import { action, download, type Item } from "./api";
import { labelOf, stateLabels } from "../../../packages/contracts/labels.ts";
import { Values } from "./Values";
import { workspaceLevels } from "../../../packages/contracts/workspace.ts";
import { type PanelState } from "./usePanel";
export function PanelRows({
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
  return (
    <>
      {" "}
      {rows.map((row) => {
        const args = { id: row.id, expectedRevision: row.revision };
        const control = (operation: string, note?: string) =>
          action(row.chat, "task.control", {
            ...args,
            operation,
            note,
          });
        return (
          <section key={row.id}>
            <div className="row">
              <strong>
                {panel === "收件箱" && !row.read ? "● " : ""}
                {row.title}
              </strong>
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
            {[
              row.body,
              typeof row.checkpoint === "string"
                ? row.checkpoint
                : row.checkpoint?.next && `下一步 · ${row.checkpoint.next}`,
              row.directory,
              row.progress,
              row.question,
              row.error,
              row.result,
            ]
              .filter(Boolean)
              .map((text, index) => (
                <Values key={index} value={text} />
              ))}
            {panel === "任务" && (
              <Collapsible>
                <CollapsibleTrigger>
                  任务详情
                  {row.attempt > 1 && ` · 第 ${row.attempt} 次执行`}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p>{row.goal}</p>
                  <p>联网查阅 · {row.access.web ? "允许" : "未授权"}</p>
                  <p>
                    项目目录 ·{" "}
                    {row.temporaryWorkspace
                      ? `仅本次 · ${workspaceLevels[row.access.workspace]} · ${row.temporaryWorkspace.directory}`
                      : row.access.workspace !== "none" &&
                          !data.projects.some(
                            (project) =>
                              !!row.binding &&
                              project.binding === row.binding &&
                              project.id ===
                                data.chats.find((c) => c.id === row.chat)
                                  ?.projectId,
                          )
                        ? "授权已失效"
                        : workspaceLevels[row.access.workspace]}
                  </p>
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
              {panel === "收件箱" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    await action(chat.id, "inbox.read", args);
                    go(row.targetChat || row.chat);
                  }}
                >
                  查看来源
                </Button>
              )}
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
                  {row.targetChat && (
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
              {panel === "项目" && (
                <>
                  <Button
                    size="sm"
                    onClick={() =>
                      edit({
                        projectId: chat.projectId === row.id ? null : row.id,
                      })
                    }
                  >
                    {chat.projectId === row.id ? "解除关联" : "关联当前聊天"}
                  </Button>
                  {!row.directory && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const directory = await askValue("绑定项目目录", "", {
                          message:
                            "输入本机绝对路径。关联的聊天可以查找和读取项目文本。修改文件和运行命令遵循各聊天的权限模式。",
                          accept: "绑定",
                        });
                        if (directory)
                          await action(chat.id, "project.bind", {
                            ...args,
                            directory,
                            watch: false,
                            confirmed: true,
                          });
                      }}
                    >
                      绑定目录
                    </Button>
                  )}
                  {!row.watch && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const directory = await askValue(
                          "本地目录的绝对路径",
                          row.directory || "",
                          {
                            message:
                              "请选择运行梭的设备上的目录。确认授权后，将处理目录中已有和新增的 CSV。",
                            accept: "下一步",
                          },
                        );
                        if (directory)
                          confirmAction(
                            `允许梭在「${chat.title}」中读取项目目录文件并监听 CSV？\n${directory}`,
                            () =>
                              action(chat.id, "project.bind", {
                                ...args,
                                directory,
                                watch: true,
                                confirmed: true,
                              }),
                          );
                      }}
                    >
                      监听 CSV 目录
                    </Button>
                  )}
                  {row.watch && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        action(chat.id, "project.bind", {
                          ...args,
                          directory: row.directory,
                          watch: false,
                          confirmed: true,
                        })
                      }
                    >
                      停止监听
                    </Button>
                  )}
                  {row.place && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => go(row.place)}
                    >
                      工作区事件
                    </Button>
                  )}
                  {row.directory && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        confirmAction("停止监听并撤销目录授权？", () =>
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
                    if (!row.detached) await edit({ archived: false }, row);
                    go(row.id);
                  }}
                >
                  {row.detached ? "查看历史" : "恢复并打开"}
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
