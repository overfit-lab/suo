import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  CalendarDays,
  CircleCheckBig,
  ExternalLink,
  Inbox as Tray,
  Mail,
  MailOpen,
  MessageCircle,
} from "lucide-react";
import type { NoticeLink } from "../../../../packages/events/index.ts";
import { action, api, timestamp, type Item } from "../api/api";
import { isViewId, viewTitle, type ViewId } from "../api/destinations";
import { queryKeys } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { Skeleton } from "../components/ui/skeleton";
import { Reply } from "../chat/Reply";
import { useCalendar, useWork } from "../api/queries";
import type { Workspace } from "../main";

function safeExternalUrl(raw: string) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}

function collectLinks(
  row: Item,
  data: Workspace["data"],
  tasks: Item[],
  schedules: Item[],
): NoticeLink[] {
  const result: NoticeLink[] = [];
  const seen = new Set<string>();
  const add = (link: NoticeLink) => {
    const key =
      link.kind === "url"
        ? `url:${link.url}`
        : link.kind === "conversation"
          ? `conversation:${link.conversationId}`
          : `page:${link.page}:${link.section ?? ""}:${link.item ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(link);
  };

  if (Array.isArray(row.links)) {
    for (const link of row.links as NoticeLink[]) {
      if (link.kind === "url") {
        if (safeExternalUrl(link.url)) add(link);
      } else if (link.kind === "conversation") {
        if (data.conversations.some((c) => c.id === link.conversationId))
          add(link);
      } else if (link.kind === "page") {
        add(link);
      }
    }
  }

  if (row.task && tasks.some((t) => t.id === row.task)) {
    add({ kind: "page", page: "tasks", item: row.task, label: "查看任务" });
  }
  if (row.schedule && schedules.some((t) => t.id === row.schedule)) {
    add({ kind: "page", page: "calendar", item: row.schedule, label: "查看日程" });
  }
  return result;
}

function noticeView(page: string, section?: string): ViewId | undefined {
  if (isViewId(page)) return page;
  return section ? "settings" : undefined;
}

export function InboxDetail(work: Workspace) {
  const { data, chat, item, go, show, openChild } = work;
  const notice = useQuery({
    queryKey: queryKeys.inbox(item),
    queryFn: () => api<Item>("inbox/" + item),
    enabled: !!item,
  });
  const workQuery = useWork(Boolean(notice.data?.task));
  const calendarQuery = useCalendar(Boolean(notice.data?.schedule));
  const { mutate, isPending } = useMutation({
    mutationFn: ({ op, row }: { op: string; row: Item }) =>
      action(chat.id, "inbox." + op, {
        id: row.id,
        expectedRevision: row.revision,
      }),
  });

  if (!item) {
    return (
      <Empty className="empty">
        <Tray aria-hidden="true" />
        <EmptyDescription>从右上角收件箱选择一条通知查看详情</EmptyDescription>
      </Empty>
    );
  }

  if (notice.isPending) {
    return <Skeleton className="h-48" aria-busy="true" />;
  }

  if (notice.isError || !notice.data) {
    return (
      <Empty className="empty">
        <Tray aria-hidden="true" />
        <EmptyDescription>这条通知已不可用</EmptyDescription>
      </Empty>
    );
  }

  const row = notice.data;
  const links = collectLinks(
    row,
    data,
    workQuery.data?.tasks ?? [],
    calendarQuery.data?.schedules ?? [],
  );
  const linkedChat = links.find((l) => l.kind === "conversation");
  const originChat = linkedChat
    ? data.conversations.find((c) => c.id === linkedChat.conversationId)
    : undefined;
  const sourceText = row.sourceLabel || originChat?.title;
  const statusText = row.archived ? "已归档" : row.read ? "已读" : "未读";
  const body = String(row.body ?? "").trim();

  function pageIcon(view: ViewId | undefined) {
    if (view === "tasks") return <CircleCheckBig />;
    if (view === "calendar") return <CalendarDays />;
    return <ArrowUpRight />;
  }

  return (
    <article className="inbox-detail" data-suo-slot="inbox-detail">
      <header className="inbox-detail-header">
        <div className="inbox-detail-title">
          <h1>{row.title}</h1>
          <small
            data-suo-slot="row-status"
            data-status={!row.read && !row.archived ? "active" : undefined}
          >
            {statusText}
          </small>
        </div>
        <div className="inbox-detail-meta">
          <time dateTime={new Date(row.created).toISOString()}>
            {timestamp(row.created, data.preferences.timezone)}
          </time>
          {sourceText && <span>· {sourceText}</span>}
        </div>
        <div className="inbox-detail-actions">
          {!row.archived && (
            <Button
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={() =>
                mutate({ op: row.read ? "unread" : "read", row })
              }
            >
              {row.read ? <Mail /> : <MailOpen />}
              {row.read ? "标为未读" : "标为已读"}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() =>
              mutate({ op: row.archived ? "restore" : "archive", row })
            }
          >
            {row.archived ? <ArchiveRestore /> : <Archive />}
            {row.archived ? "恢复通知" : "归档"}
          </Button>
          {links.map((link, index) => {
            if (link.kind === "url") {
              const href = safeExternalUrl(link.url);
              if (!href) return null;
              return (
                <a
                  key={`url-${index}`}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium hover:bg-accent"
                >
                  <ExternalLink className="size-4" />
                  {link.label || "打开链接"}
                </a>
              );
            }
            if (link.kind === "conversation") {
              return (
                <Button
                  key={`conversation-${link.conversationId}`}
                  size="sm"
                  variant="ghost"
                  onClick={() => go(link.conversationId)}
                >
                  <MessageCircle />
                  {link.label || "前往聊天"}
                </Button>
              );
            }
            const view = noticeView(link.page, link.section);
            if (!view) return null;
            return (
              <Button
                key={`page-${view}-${link.section ?? ""}-${link.item ?? ""}`}
                size="sm"
                variant="ghost"
                onClick={() =>
                  link.section
                    ? void show(view, link.section)
                    : openChild(view, link.item)
                }
              >
                {pageIcon(view)}
                {link.label || `查看${viewTitle(view)}`}
              </Button>
            );
          })}
        </div>
      </header>
      <div className="inbox-detail-body" data-suo-slot="inbox-detail-body">
        {body ? (
          <Reply text={body} />
        ) : (
          <p className="inbox-detail-empty">暂无详细内容</p>
        )}
      </div>
    </article>
  );
}
