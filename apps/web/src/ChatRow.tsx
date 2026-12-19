import { TaskProgress } from "./TaskProgress";
import { Progress, Usage } from "./Activity";
import {
  Message as ChatMessage,
  MessageContent,
  MessageFooter,
  MessageAvatar,
} from "./components/ui/message";
import { Bubble, BubbleContent } from "./components/ui/bubble";
import { Textarea } from "./components/ui/textarea";
import {
  Forward,
  Pencil,
  RotateCcw,
  Undo2,
  CircleAlert,
  CircleCheckBig,
  ChevronDown,
  Copy,
  FileText,
  GitBranch,
  Reply as ReplyIcon,
} from "lucide-react";
import { Reply } from "./Reply";
import { action, flash, download, timestamp, type Message } from "./api";
import { Dropdown, IconButton, RadioMenu } from "./components/Actions";
import { Button } from "./components/ui/button";
import { askValue, confirmChoice } from "./components/Decision";
import { stateLabels } from "../../../packages/contracts/labels.ts";
import type { ChatState } from "./useChat";
export function Avatar({ error = false }: { error?: boolean }) {
  return (
    <MessageAvatar className={"suo-avatar" + (error ? " warning" : "")}>
      {error ? (
        <CircleAlert aria-label="回复失败" />
      ) : (
        <img src="/mark.svg" alt="" width={20} />
      )}
    </MessageAvatar>
  );
}

export function renderMessage(
  state: ChatState,
  row: Message,
  previous?: Message,
) {
  if (row.meta.taskReport) return null;
  const {
    data,
    chat,
    openChild,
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
  const optimistic = row.meta.pending === true;
  const pending = optimistic
    ? state.pending.find(
        (item) => item.clientMessageId === row.meta.clientMessageId,
      )
    : undefined;
  const own =
    user &&
    !optimistic &&
    ["web", "cli", "qq"].includes(row.source) &&
    !row.meta.suppressed;
  const source = !user && messages.find((msg) => msg.id === row.meta.replyTo);
  const canRetry =
    !user &&
    row.meta.replyTo &&
    (row.role === "assistant" || row.meta.runId || row.meta.error) &&
    (!source ||
      (["web", "cli", "qq"].includes(source.source) &&
        !source.meta.suppressed));
  const editHere = editing?.id === row.id;
  const linkedTopic = data.topics.find((topic) => topic.id === row.meta.topic);
  const tasks = data.tasks.filter(
    (task) =>
      task.source === row.id || (!task.source && task.id === row.meta.task),
  );
  const quoted =
    row.role === "user" && messages.find((msg) => msg.id === row.meta.replyTo);
  return (
    <article
      id={"msg-" + row.id}
      aria-label={
        user
          ? "我的消息"
          : row.role === "assistant"
            ? state.name + "的回复"
            : "通知"
      }
      className={row.role + (target === row.id ? " found" : "")}
      key={row.id}
    >
      {day.format(row.created) !==
        day.format(previous?.created ?? Date.now()) && (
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
              {row.activity && (
                <Progress
                  live={row.activity.status === "running"}
                  activity={row.activity}
                  data={data}
                />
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
                    pending?.attachments.find((file) => file.id === id)
                      ?.title ||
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
              ) : row.meta.batchResult ? (
                <details>
                  <summary>已完成 · {row.meta.batchResult}</summary>
                  <Reply text={row.text} />
                </details>
              ) : (
                <Reply text={row.text} error={row.meta.error} />
              )}
              {tasks.map((task) => (
                <div key={task.id}>
                  <Button
                    variant="plain"
                    size="plain"
                    className="task-card"
                    onClick={() => openChild("任务", task.id)}
                  >
                    <CircleCheckBig />
                    <span className="truncate">{task.title}</span>
                    <small>{stateLabels[task.status]}</small>
                  </Button>
                  {task.status === "running" && task.chat === row.chat && (
                    <TaskProgress task={task} data={data} current />
                  )}
                </div>
              ))}
              {row.role === "user" &&
                (linkedTopic ||
                  row.source === "cli" ||
                  row.source === "qq") && (
                  <div className="flex justify-end items-center gap-2 mt-1">
                    {row.source === "cli" && <small>来自终端</small>}
                    {row.source === "qq" && <small>来自 QQ</small>}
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
                          <span className="truncate">
                            # {linkedTopic.title}
                          </span>
                          <ChevronDown />
                        </Button>
                      </RadioMenu>
                    )}
                  </div>
                )}
              {optimistic && pending?.state === "sending" && (
                <small className="pending-note">发送中…</small>
              )}
              {optimistic && pending?.state === "failed" && (
                <div className="pending-failure">
                  <small>{pending.failure?.reason || "发送失败"}</small>
                  <div className="pending-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        state.retryPending(row.meta.clientMessageId)
                      }
                    >
                      重试
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        state.editPending(row.meta.clientMessageId)
                      }
                    >
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        state.discardPending(row.meta.clientMessageId)
                      }
                    >
                      移除
                    </Button>
                  </div>
                </div>
              )}
              {row.status === "steering" && <small>正在补充指令</small>}
              {own && row.status === "queued" && (
                <div className="pending-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      const text = await askValue("编辑排队消息", row.text);
                      if (text?.trim() && text !== row.text)
                        await action(chat.id, "queue", { id: row.id, text });
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      if (
                        await confirmChoice(
                          "停止当前回复并优先发送这条消息？",
                          { accept: "立即发送" },
                        )
                      )
                        await action(chat.id, "queue", {
                          id: row.id,
                          sendNow: true,
                        });
                    }}
                  >
                    立即发送
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      action(chat.id, "queue", { id: row.id, cancel: true })
                    }
                  >
                    排队中 · 撤回
                  </Button>
                </div>
              )}
              {!optimistic && ["failed", "cancelled"].includes(row.status) && (
                <small>{stateLabels[row.status]}</small>
              )}
            </BubbleContent>
          </Bubble>
          {!editHere && !optimistic && (
            <MessageFooter className="message-actions">
              <time
                title={timestamp(row.created, data.preferences.timezone)}
                dateTime={new Date(row.created).toISOString()}
              >
                {clock.format(row.created)}
              </time>
              <Usage usage={row.activity?.usage} />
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
                <ReplyIcon />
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
