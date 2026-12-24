import { Avatar } from "./Avatar";
import { Progress, Usage } from "./Activity";
import {
  Message as ChatMessage,
  MessageContent,
  MessageFooter,
} from "./components/ui/message";
import { Bubble, BubbleContent } from "./components/ui/bubble";
import {
  Forward,
  Pencil,
  RotateCcw,
  Undo2,
  Copy,
  FileText,
  MessagesSquare,
  GitBranch,
  Reply as ReplyIcon,
} from "lucide-react";
import { Reply } from "./Reply";
import { action, flash, download, timestamp, type Message } from "./api";
import { Dropdown, IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { askValue, confirmChoice } from "./components/Decision";
import { stateLabels } from "../../../packages/contracts/labels.ts";
import type { ChatState } from "./useChat";
export function renderMessage(
  state: ChatState,
  row: Message,
  previous?: Pick<Message, "created">,
  text = row.text,
) {
  if (row.meta.taskReport) return null;
  const {
    data,
    chat,
    go,
    create,
    target,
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
  const inContext = row.seq > (chat.contextStart ?? 0);
  const canFork = chat.visibility === "private" && !chat.archived && inContext;
  const canResend =
    !user &&
    row.meta.error &&
    source &&
    ["failed", "interrupted"].includes(source.status) &&
    ["web", "cli", "qq"].includes(source.source) &&
    !source.meta.suppressed;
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
      {row.meta.switchedFrom && (
        <div className="day-label" data-suo-slot="assistant-switch">
          已切换助手
        </div>
      )}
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
                <button
                  type="button"
                  onClick={() =>
                    go(row.reference!.conversationId, row.reference!.id)
                  }
                >
                  <blockquote className="text-left">
                    {row.reference.text}
                  </blockquote>
                </button>
              )}
              {quoted && <blockquote>{quoted.text.slice(0, 120)}</blockquote>}
              {row.meta.files?.map((id: string) => (
                <a className="attachment" key={id} href={download(id)}>
                  <FileText />
                  {state.fileCatalog.find((file) => file.id === id)?.title ||
                    pending?.attachments.find((file) => file.id === id)
                      ?.title ||
                    "下载附件"}
                </a>
              ))}
              {user ? (
                <div className="user-text">{row.text}</div>
              ) : (
                <Reply text={text} error={row.meta.error} />
              )}
              {row.role === "user" &&
                (row.source === "cli" || row.source === "qq") && (
                  <div className="flex justify-end items-center gap-2 mt-1">
                    {row.source === "cli" && <small>来自终端</small>}
                    {row.source === "qq" && <small>来自 QQ</small>}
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
                <>
                  <small>排队中</small>
                  <div className="pending-actions">
                    {state.running && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          action(chat.id, "queue", { id: row.id, steer: true })
                        }
                      >
                        立即发送
                      </Button>
                    )}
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
                      onClick={() =>
                        action(chat.id, "queue", { id: row.id, cancel: true })
                      }
                    >
                      撤回
                    </Button>
                  </div>
                </>
              )}
              {!optimistic && ["failed", "cancelled"].includes(row.status) && (
                <small>{stateLabels[row.status]}</small>
              )}
            </BubbleContent>
          </Bubble>
          {!optimistic &&
            (() => {
              const timeEl = (
                <time
                  title={timestamp(row.created, data.preferences.timezone)}
                  dateTime={new Date(row.created).toISOString()}
                >
                  {clock.format(row.created)}
                </time>
              );
              return (
                <MessageFooter
                  className="message-actions"
                  data-latest={row.id === tail?.id || undefined}
                >
                  {!user && timeEl}
                  <div className="message-actions-primary">
                    {own && writable && canFork && (
                      <IconButton
                        label="修改并重发"
                        disabled={!revisable}
                        onClick={() => revise(row, "rewind")}
                      >
                        <Pencil />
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
                    {canResend && writable && canFork && (
                      <IconButton
                        label="重新发送"
                        disabled={!revisable}
                        onClick={() => revise(row, "retry")}
                      >
                        <RotateCcw />
                      </IconButton>
                    )}
                    <Usage usage={row.activity?.usage} />
                  </div>
                  <div className="message-actions-secondary">
                    <span className="action-sep" aria-hidden="true" />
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
                      data.conversations.some(
                        (item) => !item.archived && item.id !== chat.id,
                      ) && (
                        <Dropdown
                          items={data.conversations
                            .filter(
                              (item) => !item.archived && item.id !== chat.id,
                            )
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
                                await action(
                                  chat.id,
                                  "conversation.reference",
                                  {
                                    messageId: row.id,
                                    id: item.id,
                                  },
                                );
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
                      inContext &&
                      (own ||
                        (row.role === "assistant" && row.id !== tail?.id)) && (
                        <IconButton
                          label="回退到这里"
                          disabled={!revisable}
                          onClick={() => revise(row, "rewind")}
                        >
                          <Undo2 />
                        </IconButton>
                      )}
                    {canFork &&
                      row.status === "done" &&
                      !row.meta.suppressed &&
                      !row.meta.error && (
                        <>
                          <IconButton
                            label="仅带这条消息分叉"
                            onClick={() =>
                              create({
                                sourceConversationId: chat.id,
                                messageIds: [row.id],
                              })
                            }
                          >
                            <MessagesSquare />
                          </IconButton>
                          <IconButton
                            label="从这里分叉"
                            onClick={() =>
                              create({
                                sourceConversationId: chat.id,
                                throughSeq: row.seq,
                              })
                            }
                          >
                            <GitBranch />
                          </IconButton>
                        </>
                      )}
                  </div>
                  {user && timeEl}
                </MessageFooter>
              );
            })()}
        </MessageContent>
      </ChatMessage>
    </article>
  );
}
