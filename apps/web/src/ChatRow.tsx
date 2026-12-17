import { newInputTokens } from "../../../packages/contracts/policies";
import { operationNames } from "../../../packages/contracts/behavior";
import {
  Message as ChatMessage,
  MessageContent,
  MessageFooter,
  MessageAvatar,
} from "./components/ui/message";
import { Bubble, BubbleContent } from "./components/ui/bubble";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { Textarea } from "./components/ui/textarea";
import {
  Forward,
  Pencil,
  RotateCcw,
  Undo2,
  CircleAlert,
  CircleCheckBig,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  GitBranch,
  Reply,
} from "lucide-react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { action, flash, download, timestamp, type Message } from "./api";
import { Dropdown, IconButton, RadioMenu } from "./components/Actions";
import { Button } from "./components/ui/button";
import { confirmChoice } from "./components/Decision";
import { stateLabels } from "../../../packages/contracts/labels.ts";
import type { ChatState } from "./useChat";
export function Avatar({ error = false }: { error?: boolean }) {
  return (
    <MessageAvatar className={"suo-avatar" + (error ? " warning" : "")}>
      {error ? (
        <CircleAlert aria-label="回复失败" />
      ) : (
        <img src="/mark.svg" alt="梭" width={20} />
      )}
    </MessageAvatar>
  );
}

export function renderMessage(state: ChatState, row: Message, index: number) {
  const {
    data,
    chat,
    show,
    go,
    create,
    target,
    editing,
    setEditing,
    quote,
    busy,
    textarea,
    follow,
    messages,
    tail,
    day,
    clock,
    writable,
    revisable,
    revise,
  } = state;
  const user = row.role === "user";
  const own =
    user && ["web", "cli"].includes(row.source) && !row.meta.suppressed;
  const source = !user && messages.find((msg) => msg.id === row.meta.replyTo);
  const canRetry =
    !user &&
    row.meta.replyTo &&
    (row.role === "assistant" || row.meta.runId || row.meta.error) &&
    (!source ||
      (["web", "cli"].includes(source.source) && !source.meta.suppressed));
  const editHere = editing?.id === row.id;
  const run =
    row.meta.runId && data.runs.find((run) => run.id === row.meta.runId);
  const usage =
    run && !user && data.usage.find((item) => item.runId === run.id);
  const operations = run
    ? data.operations.filter((item) => item.runId === run.id)
    : [];
  const toolCount = usage?.tools ?? operations.length;
  const linkedTopic = data.topics.find((topic) => topic.id === row.meta.topic);
  const task = data.tasks.find(
    (task) =>
      task.source === row.id || (!task.source && task.id === row.meta.task),
  );
  const quoted =
    row.role === "user" && messages.find((msg) => msg.id === row.meta.replyTo);
  return (
    <article
      id={"msg-" + row.id}
      aria-label={
        user ? "我的消息" : row.role === "assistant" ? "梭的回复" : "通知"
      }
      className={row.role + (target === row.id ? " found" : "")}
      key={row.id}
    >
      {day.format(row.created) !==
        day.format(messages[index - 1]?.created ?? Date.now()) && (
        <div className="day-label">{day.format(row.created)}</div>
      )}
      <ChatMessage align={user ? "end" : "start"}>
        {!user && <Avatar error={!!row.meta.error} />}
        <MessageContent className="message-body">
          <Bubble
            align={user ? "end" : "start"}
            variant={
              user
                ? "secondary"
                : row.meta.error
                  ? "destructive"
                  : row.role === "system"
                    ? "muted"
                    : "ghost"
            }
            className={editHere ? "edit-turn" : undefined}
          >
            <BubbleContent>
              {run &&
                (usage?.reported ||
                  toolCount > 0 ||
                  run.context?.sources?.length > 0) && (
                  <Collapsible className="receipt">
                    <CollapsibleTrigger>
                      <span className="trail" />
                      {toolCount
                        ? `调用了 ${toolCount} 次工具`
                        : run.context?.sources?.length
                          ? "参考了之前的聊天"
                          : "查看用量"}
                      <ChevronRight />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      {usage?.reported && (
                        <p>
                          新增输入 {newInputTokens(usage)} · 输出 {usage.output}{" "}
                          · 缓存读取 {usage.cacheRead} 词元
                          {usage.cost > 0 &&
                            (usage.cost < 0.0001
                              ? " · 费用低于 $0.0001"
                              : ` · 约 $${usage.cost.toFixed(4)}`)}
                        </p>
                      )}
                      {usage?.summaryRequests > 0 && (
                        <p>以上用量包含 {usage.summaryRequests} 次摘要请求</p>
                      )}
                      {usage?.compactions > 0 && (
                        <p>
                          已整理上下文 {usage.compactions} 次
                          {usage.recoveries > 0 &&
                            ` · 自动恢复 ${usage.recoveries} 次`}
                        </p>
                      )}
                      {toolCount > operations.length &&
                        operations.length > 0 && (
                          <p>以下显示最近 {operations.length} 次调用</p>
                        )}
                      {operations.map((item) => (
                        <p key={item.id}>
                          {actionLabel(item.title)} ·{" "}
                          {stateLabels[item.status] || "已记录"}
                          {item.repeated && ` · 连续调用 ${item.repeated} 次`}
                        </p>
                      ))}
                      {run.context?.sources?.map(
                        (id: string, index: number) => (
                          <Button
                            size="sm"
                            key={id}
                            variant="ghost"
                            onClick={() => go(chat.id, id)}
                          >
                            查看原文 {index + 1}
                          </Button>
                        ),
                      )}
                    </CollapsibleContent>
                  </Collapsible>
                )}
              {row.reference === null && <small>引用来源已不可用</small>}
              {row.reference && (
                <Button
                  variant="plain"
                  size="plain"
                  onClick={() => go(row.reference!.chat, row.reference!.id)}
                >
                  <blockquote className="text-left">
                    {row.reference.text}
                  </blockquote>
                </Button>
              )}
              {quoted && <blockquote>{quoted.text.slice(0, 120)}</blockquote>}
              {row.meta.files?.map((id: string) => (
                <a className="attachment" key={id} href={download(id)}>
                  <FileText />
                  {data.files.find((file) => file.id === id)?.title ||
                    "下载附件"}
                </a>
              ))}
              {editHere && editing ? (
                <form
                  className="edit-message"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void revise(row, "edit");
                  }}
                >
                  <Textarea
                    autoFocus
                    aria-label="修改消息"
                    maxLength={65536}
                    value={editing.text}
                    readOnly={busy}
                    onFocus={(event) => {
                      event.currentTarget.setSelectionRange(
                        editing.text.length,
                        editing.text.length,
                      );
                      event.currentTarget.scrollIntoView({
                        block: "nearest",
                      });
                    }}
                    onChange={(event) =>
                      setEditing({ ...editing, text: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Escape" && !busy)
                        setEditing(undefined);
                      if (
                        event.key === "Enter" &&
                        (event.ctrlKey || event.metaKey)
                      )
                        event.currentTarget.form?.requestSubmit();
                    }}
                  />
                  <small>
                    {editing.tail !== tail?.id
                      ? "聊天有新消息，请取消修改并核对后重试。"
                      : `重发会移除后续 ${tail!.seq - row.seq} 条消息。已执行的操作和已保存的记忆会保留。`}
                  </small>
                  <div className="edit-buttons">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setEditing(undefined)}
                    >
                      取消
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        !revisable ||
                        editing.tail !== tail?.id ||
                        (!editing.text.trim() && !row.meta.files?.length)
                      }
                    >
                      保存并重发
                    </Button>
                  </div>
                </form>
              ) : user ? (
                <div className="user-text">{row.text}</div>
              ) : (
                <div className={"markdown " + (row.meta.error ? "red" : "")}>
                  <Markdown
                    remarkPlugins={[gfm]}
                    components={{
                      a: (props) => (
                        <a {...props} target="_blank" rel="noreferrer" />
                      ),
                      img: ({ alt }) => <span>{alt}</span>,
                    }}
                  >
                    {row.text}
                  </Markdown>
                </div>
              )}
              {task && (
                <Button
                  variant="plain"
                  size="plain"
                  className="task-card"
                  onClick={() => show("任务")}
                >
                  <CircleCheckBig />
                  <span className="truncate">{task.title}</span>
                  <small>{stateLabels[task.status]}</small>
                </Button>
              )}
              {row.role === "user" && (linkedTopic || row.source === "cli") && (
                <div className="flex justify-end items-center gap-2 mt-1">
                  {row.source === "cli" && <small>来自终端</small>}
                  {linkedTopic && (
                    <RadioMenu
                      label="所属话题"
                      value={linkedTopic.id}
                      align="end"
                      options={data.topics
                        .filter((topic) => topic.chat === chat.id)
                        .map((topic) => ({
                          label: topic.title,
                          value: topic.id,
                        }))}
                      change={async (id) => {
                        await action(chat.id, "topic.move", {
                          messageId: row.id,
                          id,
                        });
                        flash("已更正话题");
                      }}
                    >
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 min-w-0 max-w-full shrink"
                        title={linkedTopic.title}
                      >
                        <span className="truncate"># {linkedTopic.title}</span>
                        <ChevronDown />
                      </Button>
                    </RadioMenu>
                  )}
                </div>
              )}
              {row.status === "steering" && <small>正在补充指令</small>}
              {row.status === "queued" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    action(chat.id, "queue", { id: row.id, cancel: true })
                  }
                >
                  排队中 · 撤回
                </Button>
              )}
              {["failed", "cancelled"].includes(row.status) && (
                <small>{stateLabels[row.status]}</small>
              )}
            </BubbleContent>
          </Bubble>
          {!editHere && (
            <MessageFooter className="message-actions">
              <time
                title={timestamp(row.created, data.preferences.timezone)}
                dateTime={new Date(row.created).toISOString()}
              >
                {clock.format(row.created)}
              </time>
              {own && writable && (
                <IconButton
                  label="修改"
                  disabled={!revisable || !!editing}
                  onClick={() => {
                    follow.current = false;
                    setEditing({
                      id: row.id,
                      text: row.text,
                      tail: tail!.id,
                    });
                  }}
                >
                  <Pencil />
                </IconButton>
              )}
              {canRetry && writable && (
                <IconButton
                  label="重新生成"
                  disabled={!revisable || !!editing}
                  onClick={() => revise(row, "retry")}
                >
                  <RotateCcw />
                </IconButton>
              )}
              <IconButton
                label="复制"
                onClick={async () => {
                  await navigator.clipboard.writeText(row.text);
                  flash("已复制");
                }}
              >
                <Copy />
              </IconButton>
              <IconButton
                label="引用"
                onClick={() => {
                  quote(row);
                  textarea.current?.focus();
                }}
              >
                <Reply />
              </IconButton>
              {row.status === "done" &&
                data.chats.some(
                  (item) => !item.archived && item.id !== chat.id,
                ) && (
                  <Dropdown
                    items={data.chats
                      .filter((item) => !item.archived && item.id !== chat.id)
                      .map((item) => ({
                        id: item.id,
                        label: item.title,
                        onClick: async () => {
                          if (
                            !(await confirmChoice(
                              `在「${item.title}」中引用这条消息？`,
                              { accept: "引用" },
                            ))
                          )
                            return;
                          await action(chat.id, "chat.reference", {
                            messageId: row.id,
                            id: item.id,
                          });
                          go(item.id);
                        },
                      }))}
                  >
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="引用到聊天"
                      title="引用到聊天"
                    >
                      <Forward />
                    </Button>
                  </Dropdown>
                )}
              {writable &&
                (own || (row.role === "assistant" && row.id !== tail?.id)) && (
                  <IconButton
                    label="回退到这里"
                    disabled={!revisable || !!editing}
                    onClick={() => revise(row, "rewind")}
                  >
                    <Undo2 />
                  </IconButton>
                )}
              <IconButton
                label="从这里创建分支"
                onClick={() =>
                  create({
                    mode: "fork",
                    sourceConversationId: chat.id,
                    throughSeq: row.seq,
                  })
                }
              >
                <GitBranch />
              </IconButton>
            </MessageFooter>
          )}
        </MessageContent>
      </ChatMessage>
    </article>
  );
}
export function actionLabel(name?: string) {
  const labels: Record<string, string> = {
    ...operationNames,
    history: "查找聊天记录",
    topic: "整理话题",
    time: "查看时间",
    status: "查看进度",
    memory: "整理记忆",
    calendar: "查看日程",
    schedule: "安排日程",
    artifact: "整理文件",
    skill: "使用技能",
    tree: "更新自动化",
    task: "处理任务",
    agent: "安排助手",
    chat: "整理聊天",
    notify: "发送提醒",
    project: "查看项目",
  };
  return labels[name || ""] || labels[name?.split("_")[0] || ""] || "处理请求";
}
