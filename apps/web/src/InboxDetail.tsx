import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  CalendarDays,
  CircleCheckBig,
  Inbox as Tray,
  Mail,
  MailOpen,
  MessageCircle,
} from "lucide-react";
import { action, api, timestamp, type Item } from "./api";
import { Button } from "./components/ui/button";
import { Empty, EmptyDescription } from "./components/ui/empty";
import { Skeleton } from "./components/ui/skeleton";
import { Reply } from "./Reply";
import type { Workspace } from "./main";

export function InboxDetail(work: Workspace) {
  const { data, chat, item, go, openChild } = work;
  const notice = useQuery({
    queryKey: ["inbox", item, data.cursor],
    queryFn: () => api<Item>("inbox/" + item),
    enabled: !!item,
  });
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
  const origin = data.chats.find((c) => c.id === (row.targetChat || row.chat));
  const hasTask = !!row.task && data.tasks.some((t) => t.id === row.task);
  const hasSchedule =
    !!row.schedule && data.schedules.some((t) => t.id === row.schedule);
  const statusText = row.archived ? "已归档" : row.read ? "已读" : "未读";
  const body = String(row.body ?? "").trim();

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
          {origin && <span>· {origin.title}</span>}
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
          {origin && (
            <Button size="sm" variant="ghost" onClick={() => go(origin.id)}>
              <MessageCircle />
              前往聊天
            </Button>
          )}
          {hasTask && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => openChild("任务", row.task)}
            >
              <CircleCheckBig />
              查看任务
            </Button>
          )}
          {hasSchedule && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => openChild("日程", row.schedule)}
            >
              <CalendarDays />
              查看日程
            </Button>
          )}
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
