import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { ArrowUp, FileText, Paperclip, Square, X } from "lucide-react";
import type {
  CommandResult,
  DeliveryMode,
  LiveReply,
  MessageDraft,
} from "../../../../packages/contracts/http.ts";
import type { ContextUsage } from "../../../../packages/context/usage.ts";
import { action, api, flash, query, refresh, type Item, type Message } from "../api/api";
import { keysForDomains, queryKeys } from "../api/queryKeys";
import { commandTarget, slashSuggestions, type SlashSuggestion } from "./messaging";
import { isViewId } from "../api/destinations";
import { getDraft, setDraft } from "../api/storage";
import { useChatFiles } from "./useChatFiles";
import { confirmChoice } from "../components/Decision";
import { IconButton } from "../components/Actions";
import { Button } from "../components/ui/button";
import { ComposerOptions } from "./ComposerOptions";
import { ContextMeter } from "./ContextMeter";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "../components/ui/popover";
import { Textarea } from "../components/ui/textarea";
import {
  Command,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "../components/ui/command";
import type { Workspace } from "../main";

export interface ComposerHandle {
  focus: () => void;
  hasDraft: () => boolean;
  restore: (text: string, attachments: Item[], replyTo?: Message) => void;
  setReply: (message?: Message) => void;
  addFiles: (list: FileList | null) => Promise<void>;
  clearReplyIfAfter: (seq: number) => void;
  clearReplyIfMissing: (ids: ReadonlySet<string>, firstSeq: number) => void;
}

export function ChatComposer({
  work,
  name,
  empty,
  busy,
  lock,
  running,
  contextUsage,
  setDrag,
  onSendMessage,
  composerRef,
}: {
  work: Workspace;
  name: string;
  empty: boolean;
  busy: boolean;
  lock: (next: boolean) => void;
  running: LiveReply | null | undefined;
  contextUsage: ContextUsage | undefined;
  setDrag: (drag: boolean) => void;
  onSendMessage: (draft: MessageDraft) => void;
  composerRef: Ref<ComposerHandle>;
}) {
  const { draft: chatDraft, data, panel, chat, show, go, edit } = work;
  const starting = chat.id === "new";
  const [text, write] = useState<string>(() => getDraft(chat.id));
  const [uploaded, setUploaded] = useState<Item[]>([]);
  const [files, attach] = starting
    ? ([chatDraft.uploads, chatDraft.attach] as const)
    : ([uploaded, setUploaded] as const);
  const [reply, quote] = useState<Message>();
  const [result, output] = useState("");
  const [hint, suggest] = useState(false);
  const [highlight, highlightCommand] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);

  const suggestions =
    !panel && hint && text.startsWith("/")
      ? slashSuggestions.filter(
          (item) =>
            item.command.startsWith(text) || item.label.includes(text.slice(1)),
        )
      : [];

  function change(value: string) {
    highlightCommand("");
    write(value);
    setDraft(chat.id, value);
    suggest(value.startsWith("/"));
  }

  const add = useChatFiles({
    starting,
    busy,
    files,
    attach,
    lock,
    setDrag,
    upload,
    chat,
  });

  useLayoutEffect(() => {
    const input = textarea.current;
    if (input && !panel) {
      input.style.height = "auto";
      input.style.height = input.scrollHeight + "px";
    }
  }, [text, empty, panel]);

  useImperativeHandle(
    composerRef,
    () => ({
      focus: () => {
        requestAnimationFrame(() => textarea.current?.focus());
      },
      hasDraft: () => Boolean(text || files.length || reply),
      restore: (nextText, nextFiles, nextReply) => {
        change(nextText);
        attach(nextFiles);
        quote(nextReply);
        requestAnimationFrame(() => textarea.current?.focus());
      },
      setReply: (message) => {
        quote(message);
        requestAnimationFrame(() => textarea.current?.focus());
      },
      addFiles: (list) => add(list),
      clearReplyIfAfter: (seq) => {
        quote((current) => (current && current.seq > seq ? undefined : current));
      },
      clearReplyIfMissing: (ids, firstSeq) => {
        quote((current) =>
          current && current.seq >= firstSeq && !ids.has(current.id)
            ? undefined
            : current,
        );
      },
    }),
    [text, files, reply, add, attach],
  );

  function chooseSuggestion(item: SlashSuggestion) {
    if (item.view) {
      change("");
      show(item.view, item.section);
      return;
    }
    change(item.command + (item.parameters ? " " : ""));
  }

  async function runCommand() {
    if (files.length) return flash("命令不能携带附件");
    const next = commandTarget(text.trim());
    if (next) {
      change("");
      show(next.view, next.section);
      return;
    }
    if (starting) return flash("请先发送首条消息，再运行聊天命令");
    lock(true);
    try {
      const command = (confirmation?: { hash: string; revision: number }) =>
        api<CommandResult>("commands", {
          conversationId: chat.id,
          text,
          confirmed: !!confirmation,
          confirmation,
        });
      let row = await command();
      if (row.confirm) {
        if (
          !(await confirmChoice(row.text || "确认执行此命令？", {
            title: "核对命令",
          }))
        )
          return;
        if (!row.hash || row.revision === undefined) return;
        row = await command({ hash: row.hash, revision: row.revision });
      }
      const chatRefresh = [queryKeys.messages(chat.id), ...keysForDomains("shell")];
      if (row.page && isViewId(row.page)) {
        change("");
        attach([]);
        quote(undefined);
        void refresh(chatRefresh);
        show(row.page, row.section);
        return;
      }
      if (row.open) {
        await query.refetchQueries({ queryKey: queryKeys.shell() });
        go(row.open);
      } else output(row.text || "操作成功");
      change("");
      attach([]);
      quote(undefined);
      void refresh(chatRefresh);
      requestAnimationFrame(() => textarea.current?.focus());
    } finally {
      lock(false);
    }
  }

  async function send(mode: DeliveryMode = "steer") {
    if (busy || (!text.trim() && !files.length)) return;
    suggest(false);
    if (text.trim().startsWith("/")) {
      await runCommand().catch(() => {});
      return;
    }
    if (starting) {
      lock(true);
      try {
        await chatDraft.start(text.trim());
      } catch {
      } finally {
        lock(false);
      }
      return;
    }
    const draft: MessageDraft = {
      text: text.trim(),
      attachments: files,
      replyTo: reply,
      mode,
    };
    change("");
    attach([]);
    quote(undefined);
    onSendMessage(draft);
    requestAnimationFrame(() => textarea.current?.focus());
  }

  return (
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
                  onClick={() => attach(files.filter((file) => file !== row))}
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
                    suggestions.findIndex((item) => item.command === highlight),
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
            onChange={(event) => void add(event.target.files)}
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
              onClick={() => void send()}
            >
              <ArrowUp />
            </IconButton>
          )}
        </div>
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
    </>
  );
}
