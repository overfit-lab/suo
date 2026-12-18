import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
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
import { Input } from "./components/ui/input";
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
import { assistantSetup, action, type Message } from "./api";
import { IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { ComposerOptions } from "./ComposerOptions";
import { Landscape } from "./Landscape";
import type { Workspace } from "./main";
import { useChat } from "./useChat";
import { Avatar, renderMessage } from "./ChatRow";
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
    timeline,
    empty,
    suggestions,
    running,
    branch,
    load,
    change,
    send,
    add,
    shortcuts,
  } = state;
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
        <div className="greeting">
          <Landscape />
          <h1>{chat.id === "main" ? "你好，我是" + name : chat.title}</h1>
          <p>
            {chat.id === "main"
              ? "今天有什么需要我帮忙的？"
              : "在这里开始一段新的对话"}
          </p>
          {!(chat.backend || data.preferences["agent.default"]) && (
            <Button
              variant="outline"
              onClick={() => show("设置", assistantSetup(data).section)}
            >
              {assistantSetup(data).title}
            </Button>
          )}
        </div>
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
            {branch && chat.mode === "fork" && (
              <Collapsible>
                <CollapsibleTrigger>
                  分支起点 ·{" "}
                  {
                    data.chats.find(
                      (row) => row.id === chat.sourceConversationId,
                    )?.title
                  }{" "}
                  · 第 {chat.throughSeq} 条
                </CollapsibleTrigger>
                <CollapsibleContent>
                  {branch.snapshot.map((msg: Message) => (
                    <p key={msg.id}>
                      {msg.role === "user" ? "我" : name} · {msg.text}
                    </p>
                  ))}
                </CollapsibleContent>
              </Collapsible>
            )}
            {messages[0]?.seq > 1 && (
              <Button variant="ghost" className="mx-auto flex" onClick={load}>
                加载更早的消息
              </Button>
            )}
            {timeline.map((row, index) =>
              renderMessage(state, row, timeline[index - 1]),
            )}
            {running && (
              <article className="assistant live" aria-busy="true">
                <ChatMessage>
                  <Avatar />
                  <MessageContent className="message-body">
                    <Bubble variant="ghost">
                      <BubbleContent>
                        <Progress
                          key={running.id}
                          data={data}
                          activity={running.activity}
                          live
                          streaming={!!running.text}
                          pending={
                            work.inlineApprovals.find(
                              (item) => item.details?.runId === running.id,
                            )?.title
                          }
                        />
                        {running.text && <Reply text={running.text} />}
                      </BubbleContent>
                    </Bubble>
                  </MessageContent>
                </ChatMessage>
              </article>
            )}
            {!panel &&
              work.inlineApprovals.map((row) => (
                <ApprovalCard key={row.id} row={row} data={data} />
              ))}
          </MessageGroup>
        </ScrollArea>
      )}
      {messages.filter((row) => row.role === "user").length > 1 && (
        <nav className="timeline" aria-label="跳到消息">
          {messages
            .filter((row) => row.role === "user")
            .slice(-22)
            .map((row) => (
              <Tooltip key={row.id}>
                <TooltipTrigger asChild>
                  <Button
                    variant="plain"
                    size="plain"
                    aria-label={"跳到 " + (row.text.slice(0, 36) || "附件")}
                    onClick={() => {
                      follow.current = false;
                      document.getElementById("msg-" + row.id)?.scrollIntoView({
                        block: "center",
                        behavior: "smooth",
                      });
                    }}
                  >
                    <span />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="left" className="max-w-64">
                  {row.text.slice(0, 80) || "附件"}
                </TooltipContent>
              </Tooltip>
            ))}
        </nav>
      )}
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
          <>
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
                    if (event.target === textarea.current)
                      event.preventDefault();
                  }}
                >
                  <Command
                    className="h-auto"
                    label="快捷操作"
                    shouldFilter={false}
                    value={highlight || suggestions[0]?.[0] || ""}
                    onValueChange={highlightCommand}
                  >
                    <CommandList>
                      {suggestions.map(([cmd, title]) => (
                        <CommandItem
                          value={cmd}
                          onSelect={() => {
                            change("");
                            show(title);
                          }}
                          key={cmd}
                        >
                          {title}{" "}
                          <CommandShortcut className="tracking-normal">
                            {cmd}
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
                    placeholder={`给${name}发消息，或输入 / 查看快捷操作`}
                    readOnly={busy}
                    rows={1}
                    value={text}
                    onChange={(event) => change(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (
                        event.nativeEvent.isComposing ||
                        event.keyCode === 229
                      )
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
                          suggestions.findIndex(([cmd]) => cmd === highlight),
                        );
                        const delta = event.key === "ArrowDown" ? 1 : -1;
                        highlightCommand(
                          suggestions[
                            (current + delta + suggestions.length) %
                              suggestions.length
                          ][0],
                        );
                        return;
                      }
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        if (suggestions.length) {
                          const title =
                            suggestions.find(
                              ([cmd]) => cmd === highlight,
                            )?.[1] || suggestions[0][1];
                          change("");
                          show(title);
                          return;
                        }
                        void send();
                      }
                    }}
                  />
                </PopoverAnchor>
              </Popover>
              <div className="toolbar">
                <Input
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
                {running &&
                  text.trim() &&
                  !reply &&
                  !files.length &&
                  !text.startsWith("/") && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => send("steer")}
                    >
                      补充指令
                    </Button>
                  )}
                {running && !text && !files.length ? (
                  <IconButton
                    label="停止"
                    className="send"
                    onClick={() => action(chat.id, "stop")}
                  >
                    <Square fill="currentColor" />
                  </IconButton>
                ) : (
                  <IconButton
                    label="发送"
                    className="send"
                    disabled={busy || (!text.trim() && !files.length)}
                    onClick={() => send()}
                  >
                    <ArrowUp />
                  </IconButton>
                )}
              </div>
            </div>
          </>
        )}
        {empty && (
          <div className="shortcuts">
            {shortcuts.map(([label, Icon, prefix]) => (
              <Button
                variant="plain"
                size="plain"
                key={label}
                onClick={() => {
                  change(prefix + text);
                  textarea.current?.focus();
                }}
              >
                <Icon />
                {label}
              </Button>
            ))}
          </div>
        )}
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
