import { useChatFiles } from "./useChatFiles";
import { slashPages } from "./messaging";
import { rewindNotice } from "../../../packages/contracts/workspace";
import { assistantName } from "../../../packages/contracts/profile";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bell, CalendarDays, ListChecks, NotebookPen } from "lucide-react";
import { api, flash, query, refresh, type Item, type Message } from "./api";
import { confirmChoice } from "./components/Decision";
import {
  pendingRow,
  type DeliveryMode,
  type Feed,
  type MessageDraft,
} from "./messaging";
import { usePendingMessages } from "./usePendingMessages";
import type { Workspace } from "./main";

type Revision = "edit" | "retry" | "rewind";

export function useChat({
  draft: chatDraft,
  data,
  inlineApprovals,
  panel,
  chat,
  openChild,
  show,
  go,
  edit,
  create,
  target,
}: Workspace) {
  const starting = chat.id === "new";
  const base = `conversations/${chat.id}`;
  const key = "draft:" + chat.id;
  const { data: feed, error } = useQuery({
    queryKey: ["messages", chat.id],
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
  const [text, write] = useState<string>(localStorage.getItem(key) || "");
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
  const pendingApi = usePendingMessages({
    chatId: chat.id,
    messages,
    focusRevision: chat.focusRevision,
    historyRevision: feed?.historyRevision,
  });
  const pending = pendingApi.pending;
  const timeline = [
    ...messages,
    ...pending.map((item) => pendingRow(item, chat.id)),
  ];
  const empty =
    starting ||
    (feed &&
      !messages.length &&
      !pending.length &&
      !inlineApprovals.length &&
      chat.mode !== "fork");
  const suggestions =
    !panel && hint && text.startsWith("/")
      ? [...slashPages].filter(
          ([cmd, title]) =>
            cmd.startsWith(text) || title.includes(text.slice(1)),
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
    queryKey: ["branch", chat.id, chat.sourceConversationId],
    queryFn: () => api<Item>(base),
    enabled: chat.mode === "fork",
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
    const rows = await api(base + "/messages?beforeSeq=" + messages[0].seq);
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
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    suggest(value.startsWith("/"));
  }

  async function runCommand() {
    if (files.length) return flash("命令不能携带附件");
    const trimmed = text.trim();
    const page = slashPages.get(trimmed);
    if (page === "项目" || trimmed === "/project") {
      change("");
      show("设置", "projects");
      return;
    }
    if (page) {
      change("");
      show(page);
      return;
    }
    if (trimmed === "/advanced") {
      change("");
      show("高级配置");
      return;
    }
    if (starting) return flash("请先发送首条消息，再运行聊天命令");
    lock(true);
    try {
      const command = (confirmation?: { hash: string; revision: number }) =>
        api("commands", {
          chat: chat.id,
          text,
          confirmed: !!confirmation,
          confirmation,
        });
      let row = await command();
      if (row.confirm) {
        if (!(await confirmChoice(row.text, { title: "核对命令" }))) return;
        row = await command({ hash: row.hash, revision: row.revision });
      }
      if (row.open) {
        await query.refetchQueries({ queryKey: ["snapshot"] });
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

  async function send(mode: DeliveryMode = "now") {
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
      projectId:
        chat.id === "main" && !chat.shared ? chatDraft.mainProject : undefined,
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
    if (item.request.projectId) chatDraft.selectMain(item.request.projectId);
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
            (await api("messages/" + row.meta.replyTo)).msg
          : undefined;
      const { through } = await api<{ through: number }>(base + "/rewind", {
        mode,
        messageId: row.id,
        clientMessageId: crypto.randomUUID(),
        lastMessageId: mode === "edit" ? editing?.tail : tail.id,
        text: mode === "edit" ? editing?.text : undefined,
      });
      pendingApi.clear();
      if (restore) {
        if (row.meta.projectId) chatDraft.selectMain(row.meta.projectId);
        change(row.text);
        attach(
          (row.meta.files || []).map(
            (id: string) =>
              data.files.find((file) => file.id === id) || {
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
      await query.refetchQueries({ queryKey: ["messages", chat.id] });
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
  const shortcuts = [
    ["查看日程", CalendarDays, "今天有什么安排？"],
    ["添加待办", ListChecks, "待办 "],
    ["设置提醒", Bell, "明早 9 点提醒我"],
    ["记下想法", NotebookPen, "记住 "],
  ] as const;

  return {
    name: data.preferences.persona || assistantName,
    data,
    panel,
    chat,
    openChild,
    show,
    go,
    edit,
    create,
    target,
    key,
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
    messages,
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
    shortcuts,
  };
}
export type ChatState = ReturnType<typeof useChat>;
