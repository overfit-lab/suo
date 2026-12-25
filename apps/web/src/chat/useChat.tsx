import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { assistantName } from "../../../../packages/contracts/profile";
import type {
  Feed,
  MessageDetail,
  MessageDraft,
  RewindResult,
} from "../../../../packages/contracts/http.ts";
import { api, flash, query, refresh, type Item, type Message } from "../api/api";
import { keysForDomains, queryKeys } from "../api/queryKeys";
import { confirmRevision, type Revision } from "../api/confirmRevision";
import { pendingRow } from "./messaging";
import { chatTimeline } from "./chatTimeline";
import { usePendingMessages } from "./usePendingMessages";
import type { ComposerHandle } from "./ChatComposer";
import type { Workspace } from "../main";

const EMPTY_FILES: Record<string, string> = {};

export function useChat(
  work: Workspace,
  composerRef: RefObject<ComposerHandle | null>,
) {
  const { data, inlineApprovals, panel, chat, go, target } = work;
  const starting = chat.id === "new";
  const base = `conversations/${chat.id}`;
  const {
    data: feedPages,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: queryKeys.messages(chat.id),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      api<Feed>(
        base +
          "/messages" +
          (pageParam !== undefined ? `?beforeSeq=${pageParam}` : ""),
      ),
    getNextPageParam: (lastPage) => {
      const earliest = lastPage.messages[0]?.seq;
      return earliest && earliest > 1 ? earliest : undefined;
    },
    enabled: !starting,
  });
  const feed = feedPages?.pages[0];
  const [away, setAway] = useState(false);
  const [busy, lock] = useState(false);
  const [drag, setDrag] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const position = useRef(0);
  const located = useRef("");
  const exhaustedTarget = useRef<string>("");

  const matchingPages = useMemo(() => {
    const pages = feedPages?.pages ?? [];
    if (!pages.length) return pages;
    const rev = pages[0].historyRevision;
    return pages.filter((page) => page.historyRevision === rev);
  }, [feedPages?.pages]);

  const first = feed?.messages[0]?.seq || Infinity;

  const messages = useMemo(() => {
    if (!matchingPages.length) return [];
    const seen = new Set<string>();
    const combined: Message[] = [];
    for (let i = matchingPages.length - 1; i >= 0; i--) {
      for (const row of matchingPages[i].messages) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        combined.push(row);
      }
    }
    return combined;
  }, [matchingPages]);

  const messageById = useMemo(
    () => new Map(messages.map((msg) => [msg.id, msg])),
    [messages],
  );

  const fileTitles = useMemo(() => {
    if (!matchingPages.length) return EMPTY_FILES;
    let merged: Record<string, string> | undefined;
    for (let i = matchingPages.length - 1; i >= 0; i--) {
      const titles = matchingPages[i].fileTitles;
      if (!titles) continue;
      merged = merged ? { ...merged, ...titles } : { ...titles };
    }
    return merged ?? EMPTY_FILES;
  }, [matchingPages]);

  const last = messages.at(-1)?.seq;
  const pendingApi = usePendingMessages({
    conversationId: chat.id,
    messages,
    historyRevision: feed?.historyRevision,
  });
  const pending = pendingApi.pending;
  const pendingByClientId = useMemo(
    () => new Map(pending.map((item) => [item.clientMessageId, item])),
    [pending],
  );

  const timeline = useMemo(
    () =>
      chatTimeline(
        [...messages, ...pending.map((item) => pendingRow(item, chat.id))],
        feed?.live,
      ),
    [messages, pending, chat.id, feed?.live],
  );

  const empty = Boolean(
    starting ||
      (feed &&
        !messages.length &&
        !pending.length &&
        !inlineApprovals.length &&
        !chat.forkPoint),
  );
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
    enabled: !!chat.forkPoint,
  });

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
  }, [base, last, chat.read, panel]);

  const load = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return;
    if (log.current)
      position.current = log.current.scrollHeight - log.current.scrollTop;
    const result = await fetchNextPage();
    const pages = result.data?.pages ?? [];
    const latestPage = pages.at(-1);
    if (!latestPage) {
      position.current = 0;
      return;
    }
    if (latestPage.historyRevision !== feed?.historyRevision) {
      position.current = 0;
      void refresh([queryKeys.messages(chat.id)]);
      return;
    }
    if (!latestPage.messages.length && target) {
      exhaustedTarget.current = target;
    }
  }, [
    chat.id,
    feed?.historyRevision,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    target,
  ]);

  const pendingState = pending
    .map((item) => item.clientMessageId + ":" + item.state)
    .join(",");

  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !feed || panel) return;
    if (target && target !== located.current && target !== exhaustedTarget.current) {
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
      exhaustedTarget.current = target;
    }
    if (position.current) {
      el.scrollTop = el.scrollHeight - position.current;
      position.current = 0;
    } else if (follow.current) el.scrollTop = el.scrollHeight;
  }, [
    last,
    matchingPages.length,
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
    messages,
    load,
    feed,
  ]);

  useEffect(() => {
    if (!feed) return;
    composerRef.current?.clearReplyIfMissing(
      new Set(messageById.keys()),
      first,
    );
  }, [feed?.historyRevision, feed, messageById, first, composerRef]);

  const sendMessage = useCallback(
    (draft: MessageDraft) => {
      follow.current = true;
      pendingApi.send(draft);
    },
    [pendingApi],
  );

  const retryPending = useCallback(
    (clientMessageId: string) => {
      pendingApi.retry(clientMessageId);
    },
    [pendingApi],
  );

  const discardPending = useCallback(
    (clientMessageId: string) => {
      pendingApi.discard(clientMessageId);
    },
    [pendingApi],
  );

  const editPending = useCallback(
    (clientMessageId: string) => {
      const item = pendingByClientId.get(clientMessageId);
      if (!item) return;
      if (composerRef.current?.hasDraft())
        return flash("请先发送或清空输入框中的内容");
      pendingApi.discard(clientMessageId);
      composerRef.current?.restore(item.text, item.attachments, item.replyTo);
    },
    [pendingByClientId, pendingApi, composerRef],
  );

  const revise = useCallback(
    async (row: Message, mode: Revision) => {
      if (!feed || !tail || !revisable) return;
      const restore = mode === "rewind" && row.role === "user";
      if (
        !(await confirmRevision(
          mode,
          row,
          tail,
          composerRef.current?.hasDraft() ?? false,
        ))
      )
        return;
      lock(true);
      try {
        const original =
          restore && row.meta.replyTo
            ? messageById.get(row.meta.replyTo) ||
              (await api<MessageDetail>("messages/" + row.meta.replyTo)).msg
            : undefined;
        const { through } = await api<RewindResult>(base + "/rewind", {
          mode,
          messageId: row.id,
          clientMessageId: crypto.randomUUID(),
          lastMessageId: tail.id,
        });
        pendingApi.clear();
        if (restore) {
          composerRef.current?.restore(
            row.text,
            (row.meta.files || []).map((id: string) => ({
              id,
              title: fileTitles[id] || "原附件",
            })),
            original,
          );
        } else {
          composerRef.current?.clearReplyIfAfter(through);
        }
        follow.current = true;
        position.current = 0;
        setAway(false);
        if (target) go(chat.id);
        void refresh([
          queryKeys.messages(chat.id),
          ...keysForDomains("shell", "library"),
        ]);
        await query.refetchQueries({ queryKey: queryKeys.messages(chat.id) });
        if (mode === "rewind")
          flash(restore ? "已回退，可以修改后重发" : "已回退到这条回复");
        composerRef.current?.focus();
      } catch {
        void refresh([queryKeys.messages(chat.id), ...keysForDomains("shell")]);
      } finally {
        lock(false);
      }
    },
    [
      feed,
      tail,
      revisable,
      composerRef,
      messageById,
      base,
      pendingApi,
      fileTitles,
      target,
      go,
      chat.id,
    ],
  );

  const quote = useCallback(
    (message: Message) => {
      composerRef.current?.setReply(message);
    },
    [composerRef],
  );

  return {
    name: data.preferences.persona || assistantName,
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
    contextUsage: feed?.context,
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
  };
}
