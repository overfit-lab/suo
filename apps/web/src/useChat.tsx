import { useChatFiles } from "./useChatFiles";
import { commandTarget, pendingRow, slashSuggestions } from "./messaging";
import { rewindNotice } from "../../../packages/contracts/workspace";
import { assistantName } from "../../../packages/contracts/profile";
import {
  rewindPayload,
  type CommandResult,
  type DeliveryMode,
  type Feed,
  type MessageDetail,
  type MessageDraft,
  type RewindResult,
} from "../../../packages/contracts/http.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, flash, query, refresh, type Item, type Message } from "./api";
import { confirmChoice } from "./components/Decision";
import { chatTimeline } from "./chatTimeline";
import { queryKeys } from "./queryKeys";
import { useLibrary } from "./queries";
import { getDraft, setDraft } from "./storage";
import { isViewId } from "./destinations";
import { usePendingMessages } from "./usePendingMessages";
import type { Workspace } from "./main";

type Revision = "edit" | "retry" | "rewind";

export function useChat({
  draft: chatDraft,
  data,
  inlineApprovals,
  panel,
  chat,
  show,
  go,
  edit,
  create,
  target,
}: Workspace) {
  const starting = chat.id === "new";
  const base = `conversations/${chat.id}`;
  const { data: feed, error } = useQuery({
    queryKey: queryKeys.messages(chat.id),
    queryFn: () => api<Feed>(base + "/messages"),
    enabled: !starting,
  });
  const [past, history] =
    useState<Pick<Feed, "historyRevision" | "messages">>();
  const [editing, setEditing] = useState<{
    id: string;
    text: string;
    tail: string;
  }>();
  const [away, setAway] = useState(false);
  const [text, write] = useState<string>(() => getDraft(chat.id));
  const [uploaded, setUploaded] = useState<Item[]>([]);
  const [files, attach] = starting
    ? ([chatDraft.uploads, chatDraft.attach] as const)
    : ([uploaded, setUploaded] as const);
  const [reply, quote] = useState<Message>();
  const [busy, lock] = useState(false);
  const [result, output] = useState("");
  const [drag, setDrag] = useState(false);
  const [hint, suggest] = useState(false);
  const [highlight, highlightCommand] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const position = useRef(0);
  const located = useRef("");

  const older =
    past && past.historyRevision === feed?.historyRevision
      ? past.messages
      : undefined;
  const first = feed?.messages[0]?.seq || Infinity;
  const messages = [
    ...(older || []).filter((row) => row.seq < first),
    ...(feed?.messages || []),
  ];
  const last = messages.at(-1)?.seq;
  const library = useLibrary();
  const filesList = library.data?.files ?? [];
  const pendingApi = usePendingMessages({
    conversationId: chat.id,
    messages,
    historyRevision: feed?.historyRevision,
  });
  const pending = pendingApi.pending;
  const timeline = chatTimeline(
    [...messages, ...pending.map((item) => pendingRow(item, chat.id))],
    feed?.live,
  );
  const empty =
    starting ||
    (feed &&
      !messages.length &&
      !pending.length &&
      !inlineApprovals.length &&
      !chat.forkFrom);
  const suggestions =
    !panel && hint && text.startsWith("/")
      ? slashSuggestions.filter(
          (item) =>
            item.command.startsWith(text) ||
            item.label.includes(text.slice(1)),
        )
      : [];
  const running = feed?.live;
  const tail = messages.at(-1);
  const zone = data.preferences.timezone;
  const day = useMemo(
    () =>
      new Intl.DateTimeFormat("zh-CN", { dateStyle: "long", timeZone: zone }),
    [zone],
  );
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: zone,
      }),
    [zone],
  );
  const writable = !chat.archived;
  const revisable =
    writable &&
    !busy &&
    !running &&
    !pending.some((item) => item.state === "sending") &&
    !messages.some((msg) => ["running", "queued"].includes(msg.status));
  const { data: branch } = useQuery({
    queryKey: queryKeys.branch(chat.id),
    queryFn: () => api<Item>(base),
    enabled: !!chat.forkFrom,
  });

  useLayoutEffect(() => {
    const input = textarea.current;
    if (input && !panel) {
      input.style.height = "auto";
      input.style.height = input.scrollHeight + "px";
    }
  }, [text, empty, panel]);

  useLayoutEffect(() => {
    const element = log.current;
    if (!element || panel) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [empty, panel]);

  useEffect(() => {
    const read = () => {
      if (
        !panel &&
        last &&
        last > (chat.read || 0) &&
        document.visibilityState === "visible"
      )
        void api(base + "/read", { throughSeq: last });
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [last, chat.read, panel]);

  async function load() {
    if (!messages[0] || messages[0].seq <= 1) return;
    const rows = await api<Feed>(base + "/messages?beforeSeq=" + messages[0].seq);
    if (log.current)
      position.current = log.current.scrollHeight - log.current.scrollTop;
    if (rows.historyRevision !== feed?.historyRevision) {
      position.current = 0;
      refresh();
      return;
    }
    history({
      historyRevision: rows.historyRevision,
      // The newest page slides on every append. Keep its previous boundary too.
      messages: [...rows.messages, ...messages],
    });
  }

  const pendingState = pending
    .map((item) => item.clientMessageId + ":" + item.state)
    .join(",");

  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !feed || panel) return;
    if (target && target !== located.current) {
      const node = document.getElementById("msg-" + target);
      if (node) {
        located.current = target;
        node.scrollIntoView({ block: "center" });
        follow.current = false;
        return;
      }
      if (messages[0]?.seq > 1) {
        void load();
        return;
      }
    }
    if (position.current) {
      el.scrollTop = el.scrollHeight - position.current;
      position.current = 0;
    } else if (follow.current) el.scrollTop = el.scrollHeight;
  }, [
    last,
    older,
    running?.text,
    running?.activity?.plan?.length,
    running?.activity?.steps.length,
    running?.activity?.steps.at(-1)?.status,
    inlineApprovals.map((row) => row.id).join(","),
    target,
    branch,
    panel,
    feed?.historyRevision,
    pendingState,
  ]);

  useEffect(() => {
    if (feed && editing && !messages.some((msg) => msg.id === editing.id))
      setEditing(undefined);
    if (
      feed &&
      reply &&
      !messages.some((msg) => msg.id === reply.id) &&
      reply.seq >= first
    )
      quote(undefined);
  }, [feed?.historyRevision]);

  function change(value: string) {
    highlightCommand("");
    write(value);
    setDraft(chat.id, value);
    suggest(value.startsWith("/"));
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
        if (!(await confirmChoice(row.text || "确认执行此命令？", { title: "核对命令" })))
          return;
        if (!row.hash || row.revision === undefined) return;
        row = await command({ hash: row.hash, revision: row.revision });
      }
      if (row.page && isViewId(row.page)) {
        change("");
        attach([]);
        quote(undefined);
        refresh();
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
      refresh();
      requestAnimationFrame(() => textarea.current?.focus());
    } catch {
    } finally {
      lock(false);
    }
  }

  async function send(mode: DeliveryMode = "steer") {
    if (busy || (!text.trim() && !files.length)) return;
    suggest(false);
    if (text.trim().startsWith("/")) {
      await runCommand();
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
    follow.current = true;
    pendingApi.send(draft);
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function retryPending(clientMessageId: string) {
    pendingApi.retry(clientMessageId);
  }

  function discardPending(clientMessageId: string) {
    pendingApi.discard(clientMessageId);
  }

  function editPending(clientMessageId: string) {
    const item = pending.find((row) => row.clientMessageId === clientMessageId);
    if (!item) return;
    if (text || files.length || reply)
      return flash("请先发送或清空输入框中的内容");
    pendingApi.discard(clientMessageId);
    change(item.text);
    attach(item.attachments);
    quote(item.replyTo);
    requestAnimationFrame(() => textarea.current?.focus());
  }

  async function revise(row: Message, mode: Revision) {
    if (!feed || !tail || !revisable) return;
    const restore = mode === "rewind" && row.role === "user";
    const removed = tail.seq - row.seq;
    if (mode !== "edit") {
      const retry = mode === "retry";
      const after = removed ? `及之后的 ${removed} 条消息` : "";
      const detail = restore
        ? `移除这条提问${after}，把原文、引用和附件放回输入框。`
        : retry
          ? `从原提问重新开始，移除这轮回复${after}。梭会用当前设置再次执行请求。`
          : `保留这条回复，移除之后的 ${removed} 条消息。`;
      if (
        !(await confirmChoice(
          detail +
            (restore && (text || files.length || reply)
              ? "这会替换当前草稿。"
              : "") +
            rewindNotice,
          {
            title: retry ? "重新生成回复？" : "回退到这里？",
            accept: retry ? "重新生成" : "确认回退",
            destructive: !retry || !!removed,
          },
        ))
      )
        return;
    }
    lock(true);
    try {
      const original =
        restore && row.meta.replyTo
          ? messages.find((m) => m.id === row.meta.replyTo) ||
            (await api<MessageDetail>("messages/" + row.meta.replyTo)).msg
          : undefined;
      const rewind = rewindPayload(
        mode,
        {
          messageId: row.id,
          clientMessageId: crypto.randomUUID(),
          lastMessageId:
            mode === "edit" ? (editing?.tail ?? tail.id) : tail.id,
        },
        editing?.text ?? row.text,
      );
      const { through } = await api<RewindResult>(base + "/rewind", rewind);
      pendingApi.clear();
      if (restore) {
        change(row.text);
        attach(
          (row.meta.files || []).map(
            (id: string) =>
              filesList.find((file) => file.id === id) || {
                id,
                title: "原附件",
              },
          ),
        );
        quote(original);
      } else if (reply && reply.seq > through) quote(undefined);
      setEditing(undefined);
      follow.current = true;
      position.current = 0;
      setAway(false);
      if (target) go(chat.id);
      refresh();
      await query.refetchQueries({ queryKey: queryKeys.messages(chat.id) });
      if (mode === "rewind")
        flash(restore ? "已回退，可以修改后重发" : "已回退到这条回复");
      requestAnimationFrame(() => textarea.current?.focus());
    } catch {
      refresh();
    } finally {
      lock(false);
    }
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

  return {
    name: data.preferences.persona || assistantName,
    data,
    panel,
    chat,
    show,
    go,
    edit,
    create,
    target,
    error,
    history,
    editing,
    setEditing,
    away,
    setAway,
    text,
    write,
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
    fileCatalog: filesList,
    messages,
    contextUsage: feed?.context,
    timeline,
    pending,
    empty,
    suggestions,
    running,
    tail,
    day,
    clock,
    writable,
    revisable,
    branch,
    load,
    change,
    send,
    retryPending,
    editPending,
    discardPending,
    revise,
    add,
  };
}
export type ChatState = ReturnType<typeof useChat>;
