import { memo, useMemo } from "react";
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
import { Avatar } from "../shared/Avatar";
import { Progress, Usage } from "../activity/Activity";
import {
  Message as ChatMessage,
  MessageContent,
  MessageFooter,
} from "../components/ui/message";
import { Bubble, BubbleContent } from "../components/ui/bubble";
import { Reply } from "./Reply";
import {
  action,
  flash,
  download,
  timestamp,
  type Item,
  type Message,
  type ShellSnapshot,
} from "../api/api";
import { Dropdown, IconButton } from "../components/Actions";
import { Button } from "../components/ui/button";
import { askValue, confirmChoice } from "../components/Decision";
import { stateLabels } from "../../../../packages/contracts/labels.ts";
import type { PendingMessage } from "./messaging";
import type { Revision } from "../api/confirmRevision";

export interface ChatRowProps {
  row: Message;
  previousCreated?: number;
  text: string;
  assistantName: string;
  data: ShellSnapshot;
  chat: Item;
  source?: Message;
  quoted?: Message;
  pending?: PendingMessage;
  fileTitles: Record<string, string>;
  isLatest: boolean;
  isTarget: boolean;
  hasRunning: boolean;
  writable: boolean;
  revisable: boolean;
  day: Intl.DateTimeFormat;
  clock: Intl.DateTimeFormat;
  onQuote: (message: Message) => void;
  onRevise: (message: Message, mode: Revision) => void;
  onGo: (conversationId: string, messageId?: string) => void;
  onCreate: (opts?: Record<string, unknown>) => Promise<void>;
  onRetryPending: (clientMessageId: string) => void;
  onEditPending: (clientMessageId: string) => void;
  onDiscardPending: (clientMessageId: string) => void;
}

export const ChatRow = memo(function ChatRow({
  row,
  previousCreated,
  text,
  assistantName,
  data,
  chat,
  source,
  quoted,
  pending,
  fileTitles,
  isLatest,
  isTarget,
  hasRunning,
  writable,
  revisable,
  day,
  clock,
  onQuote,
  onRevise,
  onGo,
  onCreate,
  onRetryPending,
  onEditPending,
  onDiscardPending,
}: ChatRowProps) {
  if (row.meta.taskReport) return null;

  const user = row.role === "user";
  const optimistic = row.meta.pending === true;
  const own =
    user &&
    !optimistic &&
    ["web", "cli", "qq"].includes(row.source) &&
    !row.meta.suppressed;
  const inContext = row.seq > (chat.contextStart ?? 0);
  const canFork = chat.visibility === "private" && !chat.archived && inContext;
  const canResend =
    !user &&
    row.meta.error &&
    source &&
    ["failed", "interrupted"].includes(source.status) &&
    ["web", "cli", "qq"].includes(source.source) &&
    !source.meta.suppressed;

  const forwardTargets = useMemo(
    () =>
      row.status === "done"
        ? data.conversations.filter(
            (item) => !item.archived && item.id !== chat.id,
          )
        : [],
    [row.status, data.conversations, chat.id],
  );

  const showDay =
    day.format(row.created) !== day.format(previousCreated ?? Date.now());

  const timeEl = !optimistic ? (
    <time
      title={timestamp(row.created, data.preferences.timezone)}
      dateTime={new Date(row.created).toISOString()}
    >
      {clock.format(row.created)}
    </time>
  ) : null;

  return (
    <article
      id={"msg-" + row.id}
      aria-label={
        user
          ? "我的消息"
          : row.role === "assistant"
            ? assistantName + "的回复"
            : "通知"
      }
      className={row.role + (isTarget ? " found" : "")}
    >
      {row.meta.switchedFrom && (
        <div className="day-label" data-suo-slot="assistant-switch">
          已切换助手
        </div>
      )}
      {showDay && <div className="day-label">{day.format(row.created)}</div>}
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
                    onGo(row.reference!.conversationId, row.reference!.id)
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
                  {fileTitles[id] ||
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
                (row.source === "cli" ||
                  row.source === "qq" ||
                  row.source === "weixin") && (
                  <div className="flex justify-end items-center gap-2 mt-1">
                    {row.source === "cli" && <small>来自终端</small>}
                    {row.source === "qq" && <small>来自 QQ</small>}
                    {row.source === "weixin" && <small>来自微信</small>}
                  </div>
                )}
              {Array.isArray(row.meta.reactions) &&
                row.meta.reactions.length > 0 && (
                  <div
                    className={
                      "message-reactions" + (user ? " is-user" : "")
                    }
                    data-suo-slot="message-reactions"
                    aria-label="表情回应"
                  >
                    {row.meta.reactions
                      .filter((item): item is string => typeof item === "string")
                      .map((emoji) => (
                        <span key={emoji} className="message-reaction-pill">
                          {emoji}
                        </span>
                      ))}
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
                      onClick={() => onRetryPending(row.meta.clientMessageId)}
                    >
                      重试
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onEditPending(row.meta.clientMessageId)}
                    >
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onDiscardPending(row.meta.clientMessageId)}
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
                    {hasRunning && (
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
                        const edited = await askValue("编辑排队消息", row.text);
                        if (edited?.trim() && edited !== row.text)
                          await action(chat.id, "queue", {
                            id: row.id,
                            text: edited,
                          });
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
          {!optimistic && (
            <MessageFooter
              className="message-actions"
              data-latest={isLatest || undefined}
            >
              {!user && timeEl}
              <div className="message-actions-primary">
                {own && writable && canFork && (
                  <IconButton
                    label="修改并重发"
                    disabled={!revisable}
                    onClick={() => onRevise(row, "rewind")}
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
                    onClick={() => onRevise(row, "retry")}
                  >
                    <RotateCcw />
                  </IconButton>
                )}
                <Usage usage={row.activity?.usage} />
              </div>
              <div className="message-actions-secondary">
                <span className="action-sep" aria-hidden="true" />
                <IconButton label="引用" onClick={() => onQuote(row)}>
                  <ReplyIcon />
                </IconButton>
                {forwardTargets.length > 0 && (
                  <Dropdown
                    items={forwardTargets.map((item) => ({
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
                        await action(chat.id, "conversation.reference", {
                          messageId: row.id,
                          id: item.id,
                        });
                        onGo(item.id);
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
                  (own || (row.role === "assistant" && !isLatest)) && (
                    <IconButton
                      label="回退到这里"
                      disabled={!revisable}
                      onClick={() => onRevise(row, "rewind")}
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
                          void onCreate({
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
                          void onCreate({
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
          )}
        </MessageContent>
      </ChatMessage>
    </article>
  );
});
