import { WorkspaceBar } from "./WorkspaceBar";
import { Progress } from "./Activity";
import { ApprovalCard } from "./ApprovalCard";
import {
  MessageGroup,
  Message as ChatMessage,
  MessageContent,
} from "./components/ui/message";
import { Bubble, BubbleContent } from "./components/ui/bubble";
import { ScrollArea } from "./components/ui/scroll-area";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "./components/ui/popover";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { Dialog, DialogTitle, DialogContent } from "./components/ui/dialog";
import { Textarea } from "./components/ui/textarea";

import {
  Command,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "./components/ui/command";
import {
  ArrowDown,
  ArrowUp,
  FileText,
  Paperclip,
  Square,
  X,
} from "lucide-react";
import { Reply } from "./Reply";
import { action, type Message } from "./api";
import { IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { ComposerOptions } from "./ComposerOptions";
import { ContextMeter } from "./ContextMeter";
import { Welcome } from "./Welcome";
import type { SlashSuggestion } from "./messaging";
import type { Workspace } from "./main";
import { useChat } from "./useChat";
import { Avatar } from "./Avatar";
import { renderMessage } from "./ChatRow";
import { Timeline } from "./Timeline";
export function Chat(work: Workspace) {
  const state = useChat(work);
  const {
    data,
    name,
    panel,
    chat,
    show,
    edit,
    error,
    away,
    setAway,
    text,
    files,
    attach,
    reply,
    quote,
    busy,
    result,
    output,
    drag,
    setDrag,
    suggest,
    highlight,
    highlightCommand,
    textarea,
    upload,
    log,
    follow,
    messages,
    contextUsage,
    timeline,
    empty,
    suggestions,
    running,
    branch,
    load,
    change,
    send,
    add,
  } = state;
  function chooseSuggestion(item: SlashSuggestion) {
    if (item.view) {
      change("");
      show(item.view, item.section);
      return;
    }
    change(item.command + (item.parameters ? " " : ""));
  }
  return (
    <div
      className={"conversation " + (empty ? "welcome" : "")}
      inert={!!panel}
      onDragOver={(event) => {
        event.preventDefault();
        setDrag(true);
      }}
      onDrop={(event) => {
        event.preventDefault();
        void add(event.dataTransfer.files);
      }}
    >
      {drag && (
        <div className="drop" onDragLeave={() => setDrag(false)}>
          松开以上传文件
        </div>
      )}
      {empty ? (
        <Welcome {...{ data, chat, name, show }} />
      ) : (
        <ScrollArea
          className="log-frame"
          viewportProps={{
            className: "log",
            ref: log,
            "aria-label": "聊天记录",
            role: "region",
            tabIndex: 0,
            onScroll: (event) => {
              const el = event.currentTarget;
              follow.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 90;
              setAway(!follow.current);
            },
          }}
        >
          <MessageGroup className="column thread">
            {error && <p>{error.message}</p>}
            {branch?.seed && chat.forkPoint && (
              <Collapsible>
                <CollapsibleTrigger>
                  分叉来源 · {branch.seed.sourceTitle}
                  {branch.seed.throughSeq
                    ? ` · 截至第 ${branch.seed.throughSeq} 条`
                    : " · 所选消息"}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p>{branch.seed.text || "来源消息已移除"}</p>
                </CollapsibleContent>
              </Collapsible>
            )}
            {messages[0]?.seq > 1 && (
              <Button variant="ghost" className="mx-auto flex" onClick={load}>
                加载更早的消息
              </Button>
            )}
            {timeline.map((row, index) => {
              const previous = timeline[index - 1];
              if (row.message)
                return renderMessage(state, row.message, previous, row.text);
              const { live } = row;
              return (
                <article
                  key={row.key}
                  className={live ? "assistant live" : "assistant"}
                  aria-label={name + "的回复"}
                  aria-busy={live ? true : undefined}
                >
                  <ChatMessage>
                    <Avatar />
                    <MessageContent className="message-body">
                      <Bubble variant="ghost">
                        <BubbleContent>
                          {live && (
                            <Progress
                              key={live.id}
                              data={data}
                              activity={live.activity}
                              live
                              streaming={!!row.text}
                              pending={
                                work.inlineApprovals.find(
                                  (item) => item.details?.runId === live.id,
                                )?.title
                              }
                            />
                          )}
                          {row.text && <Reply text={row.text} />}
                        </BubbleContent>
                      </Bubble>
                    </MessageContent>
                  </ChatMessage>
                </article>
              );
            })}
            {!panel &&
              work.inlineApprovals.map((row) => (
                <ApprovalCard key={row.id} row={row} data={data} />
              ))}
          </MessageGroup>
        </ScrollArea>
      )}
      <Timeline messages={messages} log={log} follow={follow} />
      <div className="column compose-area">
        {!empty && away && (
          <Button
            size={work.inlineApprovals.length ? "sm" : "icon"}
            variant="ghost"
            className={
              work.inlineApprovals.length ? "to-latest pending" : "to-latest"
            }
            aria-label={
              work.inlineApprovals.length ? "查看待审批操作" : "回到最新消息"
            }
            onClick={() => {
              follow.current = true;
              log.current?.scrollTo({
                top: log.current.scrollHeight,
                behavior: "smooth",
              });
            }}
          >
            <ArrowDown />
            {!!work.inlineApprovals.length &&
              `${work.inlineApprovals.length} 项待审批`}
          </Button>
        )}
        {chat.archived ? (
          <Button onClick={() => edit({ archived: false })}>恢复聊天</Button>
        ) : (
          <div className="composer">
            <Popover
              open={suggestions.length > 0}
              onOpenChange={(open) => {
                if (!open) suggest(false);
              }}
            >
              <PopoverContent
                className="commands"
                side="top"
                align="start"
                collisionPadding={10}
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
                onInteractOutside={(event) => {
                  if (event.target === textarea.current) event.preventDefault();
                }}
              >
                <Command
                  className="h-auto"
                  label="快捷操作"
                  shouldFilter={false}
                  value={highlight || suggestions[0]?.command || ""}
                  onValueChange={highlightCommand}
                >
                  <CommandList>
                    {suggestions.map((item) => (
                      <CommandItem
                        value={item.command}
                        onSelect={() => chooseSuggestion(item)}
                        key={item.command}
                      >
                        {item.label}{" "}
                        <CommandShortcut className="tracking-normal">
                          {item.command}
                        </CommandShortcut>
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              </PopoverContent>
              {(reply || files.length > 0) && (
                <div className="compose-extras">
                  {reply && (
                    <div className="row">
                      <blockquote className="truncate">
                        {reply.text || "已引用附件"}
                      </blockquote>
                      <IconButton
                        label="取消引用"
                        onClick={() => quote(undefined)}
                      >
                        <X />
                      </IconButton>
                    </div>
                  )}
                  {files.map((row) => (
                    <Button
                      variant="plain"
                      size="plain"
                      key={row.id}
                      className="attachment"
                      onClick={() =>
                        attach(files.filter((file) => file !== row))
                      }
                    >
                      <FileText />
                      {row.title}
                      <X />
                    </Button>
                  ))}
                </div>
              )}
              <PopoverAnchor asChild>
                <Textarea
                  ref={textarea}
                  aria-label="消息"
                  placeholder={`给${name}发消息，输入 / 查看快捷操作`}
                  readOnly={busy}
                  rows={1}
                  value={text}
                  onValueChange={change}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229)
                      return;
                    if (event.key === "Escape") suggest(false);
                    if (
                      suggestions.length &&
                      !event.shiftKey &&
                      (event.key === "ArrowDown" || event.key === "ArrowUp")
                    ) {
                      event.preventDefault();
                      const current = Math.max(
                        0,
                        suggestions.findIndex(
                          (item) => item.command === highlight,
                        ),
                      );
                      const delta = event.key === "ArrowDown" ? 1 : -1;
                      highlightCommand(
                        suggestions[
                          (current + delta + suggestions.length) %
                            suggestions.length
                        ].command,
                      );
                      return;
                    }
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      if (suggestions.length) {
                        const item =
                          suggestions.find(
                            (entry) => entry.command === highlight,
                          ) || suggestions[0];
                        chooseSuggestion(item);
                        return;
                      }
                      void send();
                    }
                  }}
                />
              </PopoverAnchor>
            </Popover>
            <div className="toolbar">
              <input
                type="file"
                ref={upload}
                hidden
                multiple
                onChange={(event) => add(event.target.files)}
              />
              <IconButton
                label="添加附件"
                disabled={busy}
                onClick={() => upload.current?.click()}
              >
                <Paperclip />
              </IconButton>
              <ComposerOptions {...{ chat, data, edit, show, panel }} />
              <ContextMeter
                chatId={chat.id}
                usage={contextUsage}
                disabled={busy}
              />
              {running && !text && !files.length ? (
                <IconButton
                  label="停止"
                  className="send"
                  onClick={() => action(chat.id, "stop", { id: running.id })}
                >
                  <Square fill="currentColor" />
                </IconButton>
              ) : (
                <IconButton
                  label="发送"
                  data-agent-confirm="发送这条消息"
                  className="send"
                  disabled={busy || (!text.trim() && !files.length)}
                  onClick={() => send()}
                >
                  <ArrowUp />
                </IconButton>
              )}
            </div>
          </div>
        )}
        {!chat.archived && <WorkspaceBar work={work} />}
      </div>
      {!panel && result && (
        <Dialog open onOpenChange={(open) => !open && output("")}>
          <DialogContent
            aria-describedby={undefined}
            className="max-h-[85dvh] overflow-auto"
          >
            <DialogTitle>命令结果</DialogTitle>
            <pre>{result}</pre>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
