import { assistantName } from "../../../packages/contracts/profile";
import { useState, useRef, useLayoutEffect, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bell, ListChecks, NotebookPen, CalendarDays } from "lucide-react";
import { api, refresh, query, flash, type Item, type Message } from "./api";
import { confirmChoice } from "./components/Decision";
import type { Workspace } from "./main";
const slashPages = new Map([
  ["/task list", "任务"],
  ["/schedule list", "日程"],
  ["/search", "搜索"],
  ["/files", "文件"],
  ["/topic list", "话题"],
  ["/memory list", "记忆"],
  ["/rule list", "自动化"],
  ["/settings", "设置"],
]);

type Feed = {
  messages: Message[];
  live: { id: string; text: string; activity?: Message["activity"] } | null;
  historyRevision: number;
};
type Revision = "edit" | "retry" | "rewind";
export function useChat({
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
  const base = `conversations/${chat.id}`,
    key = "draft:" + chat.id;
  const { data: feed, error } = useQuery({
    queryKey: ["messages", chat.id],
    queryFn: () => api<Feed>(base + "/messages"),
  });
  const [past, history] =
      useState<Pick<Feed, "historyRevision" | "messages">>(),
    [editing, setEditing] = useState<{
      id: string;
      text: string;
      tail: string;
    }>(),
    [away, setAway] = useState(false),
    [text, write] = useState<string>(localStorage.getItem(key) || ""),
    [files, attach] = useState<Item[]>([]),
    [reply, quote] = useState<Message>(),
    [busy, lock] = useState(false),
    [result, output] = useState(""),
    [drag, setDrag] = useState(false),
    [hint, suggest] = useState(false),
    [highlight, highlightCommand] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null),
    upload = useRef<HTMLInputElement>(null),
    log = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    attempt = useRef({ body: "", id: "" }),
    position = useRef(0),
    located = useRef("");
  const older =
    past && past.historyRevision === feed?.historyRevision
      ? past.messages
      : undefined;
  const first = feed?.messages[0]?.seq || Infinity,
    messages = [
      ...(older || []).filter((row) => row.seq < first),
      ...(feed?.messages || []),
    ],
    last = messages.at(-1)?.seq,
    empty =
      feed &&
      !messages.length &&
      !inlineApprovals.length &&
      chat.mode !== "fork";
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
  async function send(mode: "queue" | "steer" = "queue") {
    if (busy || (!text.trim() && !files.length)) return;
    lock(true);
    suggest(false);
    try {
      if (text.trim().startsWith("/")) {
        if (files.length) return flash("命令不能携带附件");
        const page = slashPages.get(text.trim());
        if (page) {
          change("");
          show(page);
          return;
        }
        if (text.trim() === "/advanced") {
          change("");
          show("高级配置");
          return;
        }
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
      } else {
        const body = {
          mode,
          text,
          attachmentIds: files.map((row) => row.id),
          replyTo: reply?.id,
          focusRevision: chat.focusRevision,
          historyRevision: feed?.historyRevision,
        };
        if (attempt.current.body !== JSON.stringify(body))
          attempt.current = {
            body: JSON.stringify(body),
            id: crypto.randomUUID(),
          };
        const receipt = await api(base + "/messages", {
          ...body,
          clientMessageId: attempt.current.id,
        });
        attempt.current.body = "";
        if (mode === "steer" && receipt.delivery === "queued")
          flash("已排队，将在当前回复结束后处理");
        follow.current = true;
      }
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
            "已执行的操作和已保存的记忆会保留。",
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
      if (restore) {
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
  async function add(list: FileList | null) {
    setDrag(false);
    if (!list || busy) return;
    if (files.length + list.length > 12) return flash("一次最多添加 12 个附件");
    lock(true);
    try {
      for (const file of Array.from(list)) {
        if (file.size > 20971520) {
          flash("单个文件不能超过 20 MB");
          continue;
        }
        const body = new FormData();
        body.append("file", file);
        const row = await api("artifacts?chat=" + chat.id, body);
        attach((current) => [...current, row]);
      }
    } catch {
    } finally {
      lock(false);
      if (upload.current) upload.current.value = "";
    }
  }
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
    revise,
    add,
    shortcuts,
  };
}
export type ChatState = ReturnType<typeof useChat>;
