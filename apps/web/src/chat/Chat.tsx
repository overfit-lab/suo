import { useRef } from "react";
import { ArrowDown } from "lucide-react";
import { WorkspaceBar } from "../shell/WorkspaceBar";
import { Progress } from "../activity/Activity";
import { ApprovalCard } from "../shared/ApprovalCard";
import {
  MessageGroup,
  Message as ChatMessage,
  MessageContent,
} from "../components/ui/message";
import { Bubble, BubbleContent } from "../components/ui/bubble";
import { ScrollArea } from "../components/ui/scroll-area";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "../components/ui/collapsible";
import { Reply } from "./Reply";
import { Button } from "../components/ui/button";
import { Welcome } from "../shell/Welcome";
import { Avatar } from "../shared/Avatar";
import { ChatRow } from "./ChatRow";
import { ChatComposer, type ComposerHandle } from "./ChatComposer";
import { Timeline } from "../activity/Timeline";
import { useChat } from "./useChat";
import type { Workspace } from "../main";

export function Chat(work: Workspace) {
  const composerRef = useRef<ComposerHandle>(null);
  const state = useChat(work, composerRef);
  const { data, panel, chat, show, go, edit, create, target } = work;
  const {
    name,
    error,
    away,
    setAway,
    busy,
    lock,
    drag,
    setDrag,
    log,
    follow,
    messages,
    messageById,
    fileTitles,
    pendingByClientId,
    contextUsage,
    timeline,
    empty,
    running,
    tail,
    day,
    clock,
    writable,
    revisable,
    branch,
    load,
    sendMessage,
    retryPending,
    editPending,
    discardPending,
    revise,
    quote,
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
        void composerRef.current?.addFiles(event.dataTransfer.files);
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
              if (row.message) {
                const msg = row.message;
                const replyToId =
                  typeof msg.meta.replyTo === "string"
                    ? msg.meta.replyTo
                    : undefined;
                const related = replyToId
                  ? messageById.get(replyToId)
                  : undefined;
                const pendingItem =
                  msg.meta.pending === true &&
                  typeof msg.meta.clientMessageId === "string"
                    ? pendingByClientId.get(msg.meta.clientMessageId)
                    : undefined;
                return (
                  <ChatRow
                    key={row.key}
                    row={msg}
                    previousCreated={previous?.created}
                    text={row.text}
                    assistantName={name}
                    data={data}
                    chat={chat}
                    source={msg.role !== "user" ? related : undefined}
                    quoted={msg.role === "user" ? related : undefined}
                    pending={pendingItem}
                    fileTitles={fileTitles}
                    isLatest={msg.id === tail?.id}
                    isTarget={target === msg.id}
                    hasRunning={Boolean(running)}
                    writable={writable}
                    revisable={revisable}
                    day={day}
                    clock={clock}
                    onQuote={quote}
                    onRevise={revise}
                    onGo={go}
                    onCreate={create}
                    onRetryPending={retryPending}
                    onEditPending={editPending}
                    onDiscardPending={discardPending}
                  />
                );
              }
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
          <ChatComposer
            work={work}
            name={name}
            empty={empty}
            busy={busy}
            lock={lock}
            running={running}
            contextUsage={contextUsage}
            setDrag={setDrag}
            onSendMessage={sendMessage}
            composerRef={composerRef}
          />
        )}
        {!chat.archived && <WorkspaceBar work={work} />}
      </div>
    </div>
  );
}
