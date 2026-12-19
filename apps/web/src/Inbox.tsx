import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Inbox as Tray,
} from "lucide-react";
import { action, api, flash, timestamp, type Item } from "./api";
import { ApprovalCard } from "./ApprovalCard";
import { Reply } from "./Reply";
import { Button } from "./components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import type { Workspace } from "./main";
import "./inbox.css";

export function Inbox({
  chat,
  data,
  go,
  openChild,
  filter,
  selectFilter,
}: Workspace) {
  const { total, unread } = data.inbox;
  const archive = filter === "archive";
  const page = useInfiniteQuery({
    queryKey: ["inbox", filter],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api<{ rows: Item[]; next: string | null }>(
        `inbox?filter=${filter}&before=${encodeURIComponent(pageParam)}`,
      ),
    getNextPageParam: (p) => p.next,
  });
  const items = page.data?.pages.flatMap((p) => p.rows) ?? [];
  const { mutate, isPending } = useMutation({
    mutationFn: ({ op, row }: { op: string; row?: Item }) =>
      action(
        chat.id,
        "inbox." + op,
        row ? { id: row.id, expectedRevision: row.revision } : {},
      ),
    onSuccess: (res, { op }) => {
      if (op === "archiveRead") flash(`已归档 ${res.count} 条通知`);
    },
  });
  return (
    <div className="inbox-page">
      {!!data.approvals.length && (
        <div className="pending-notices">
          <h2>等待你确认 · {data.approvals.length}</h2>
          {data.approvals.map((row) => (
            <ApprovalCard key={row.id} row={row} data={data} />
          ))}
        </div>
      )}
      <Tabs value={filter} onValueChange={selectFilter}>
        <TabsList className="tabs" variant="line" aria-label="通知分类">
          <TabsTrigger value="active">全部通知</TabsTrigger>
          <TabsTrigger value="unread">
            未读{unread ? ` ${unread}` : ""}
          </TabsTrigger>
          <TabsTrigger value="archive">已归档</TabsTrigger>
        </TabsList>
      </Tabs>
      {!archive && (unread > 0 || (filter === "active" && total > unread)) && (
        <div className="notice-actions">
          {unread > 0 && (
            <Button
              disabled={isPending}
              size="sm"
              variant="ghost"
              onClick={() => mutate({ op: "readAll" })}
            >
              全部标为已读
            </Button>
          )}
          {filter === "active" && total > unread && (
            <Button
              disabled={isPending}
              size="sm"
              variant="ghost"
              onClick={() => mutate({ op: "archiveRead" })}
            >
              <Archive />
              归档已读
            </Button>
          )}
        </div>
      )}
      {page.isPending ? (
        <p role="status">正在读取通知…</p>
      ) : page.isError ? (
        <Button variant="outline" onClick={() => page.refetch()}>
          重新加载通知
        </Button>
      ) : (
        !items.length && (
          <div className="notice-empty">
            <Tray />
            {archive
              ? "归档的通知会保存在这里"
              : filter === "unread"
                ? "通知已全部读完"
                : "有新通知时会显示在这里"}
          </div>
        )
      )}
      {items.map((row) => {
        const origin = data.chats.find(
          (c) => c.id === (row.targetChat || row.chat),
        );
        const source =
          row.task && data.tasks.some((t) => t.id === row.task)
            ? { page: "任务", id: row.task }
            : row.schedule && data.schedules.some((t) => t.id === row.schedule)
              ? { page: "日程", id: row.schedule }
              : null;
        const showSource = () => {
          if (source) openChild(source.page, source.id);
          else if (origin) go(origin.id);
        };
        return (
          <article key={row.id} aria-label={row.title} data-unread={!row.read}>
            <h3>
              {!row.read && <i aria-label="未读" />}
              {row.title}
            </h3>
            <small>
              {origin && origin.title + " · "}
              {timestamp(row.created, data.preferences.timezone)}
            </small>
            <Reply text={row.body} />
            <div className="notice-actions">
              {(source || origin) && (
                <Button
                  disabled={isPending}
                  variant="link"
                  size="sm"
                  onClick={() => {
                    if (row.read) showSource();
                    else mutate({ op: "read", row }, { onSuccess: showSource });
                  }}
                >
                  {source ? "查看" + source.page : "查看来源"}
                  <ArrowUpRight />
                </Button>
              )}
              {!archive && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isPending}
                  onClick={() =>
                    mutate({ op: row.read ? "unread" : "read", row })
                  }
                >
                  {row.read ? "标为未读" : "标为已读"}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={isPending}
                onClick={() =>
                  mutate({ op: archive ? "restore" : "archive", row })
                }
              >
                {archive ? (
                  <>
                    <ArchiveRestore />
                    移回收件箱
                  </>
                ) : (
                  <>
                    <Archive />
                    归档
                  </>
                )}
              </Button>
            </div>
          </article>
        );
      })}
      {page.hasNextPage && (
        <Button
          disabled={page.isFetching}
          variant="outline"
          onClick={() => page.fetchNextPage()}
        >
          加载更多通知
        </Button>
      )}
    </div>
  );
}
