import { useState } from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { CheckCheck, Inbox as Tray, Trash2 } from "lucide-react";
import type { InboxFilter } from "../../../../packages/contracts/index.ts";
import type { InboxPage } from "../../../../packages/contracts/http.ts";
import { action, api, timestamp, type Item } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { IconButton } from "../components/Actions";
import type { Workspace } from "../main";

export function InboxPopover({
  work,
  open,
  onOpenChange,
}: {
  work: Workspace;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data, chat, openChild } = work;
  const { total, unread } = data.inbox;
  const readCount = Math.max(0, total - unread);
  const badgeCount = unread;
  const [filter, setFilter] =
    useState<Extract<InboxFilter, "active" | "archive">>("active");

  const inbox = useInfiniteQuery({
    queryKey: queryKeys.inboxPopover(filter),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<InboxPage>(
        `inbox?filter=${filter}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    getNextPageParam: (page) => page.next ?? undefined,
    enabled: open,
  });
  const items = (() => {
    const seen = new Set<string>();
    const result: Item[] = [];
    for (const page of inbox.data?.pages ?? []) {
      for (const row of page.rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        result.push(row);
      }
    }
    return result;
  })();

  function handleOpenChange(nextOpen: boolean) {
    onOpenChange(nextOpen);
  }

  function switchFilter(next: Extract<InboxFilter, "active" | "archive">) {
    if (next === filter) return;
    setFilter(next);
  }

  const { mutate, isPending } = useMutation({
    mutationFn: ({ op, row }: { op: string; row?: Item }) =>
      action(
        chat.id,
        "inbox." + op,
        row ? { id: row.id, expectedRevision: row.revision } : {},
      ),
  });

  function openNotice(row: Item) {
    const navigate = () => {
      handleOpenChange(false);
      openChild("inbox", row.id);
    };
    if (row.read) navigate();
    else mutate({ op: "read", row }, { onSuccess: navigate });
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="打开收件箱"
          title="打开收件箱"
          className="capsule-nav"
          aria-expanded={open}
        >
          <Tray />
          {!!badgeCount && <span className="capsule-dot" aria-hidden="true" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="topbar-popover inbox-popover"
      >
        <div className="topbar-popover-header">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={filter === "active" ? "secondary" : "ghost"}
              onClick={() => switchFilter("active")}
            >
              收件箱
            </Button>
            <Button
              size="sm"
              variant={filter === "archive" ? "secondary" : "ghost"}
              onClick={() => switchFilter("archive")}
            >
              已归档
            </Button>
          </div>
          {filter === "active" && total > 0 && (
            <div className="topbar-popover-actions">
              <IconButton
                label="全部标为已读"
                disabled={isPending || unread === 0}
                onClick={() => mutate({ op: "readAll" })}
              >
                <CheckCheck />
              </IconButton>
              <IconButton
                label="清除已读"
                disabled={isPending || readCount === 0}
                onClick={() => mutate({ op: "archiveRead" })}
              >
                <Trash2 />
              </IconButton>
            </div>
          )}
        </div>
        <div className="topbar-popover-list">
          {inbox.isPending ? (
            <p className="topbar-popover-empty" role="status">
              正在读取通知…
            </p>
          ) : inbox.isError ? (
            <p className="topbar-popover-empty" role="alert">
              读取通知失败
            </p>
          ) : !items.length ? (
            <p className="topbar-popover-empty">
              {filter === "archive" ? "暂无已归档通知" : "暂无通知"}
            </p>
          ) : (
            <>
              {items.map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className="inbox-popover-item"
                  data-unread={!row.read || undefined}
                  onClick={() => openNotice(row)}
                >
                  <div className="inbox-popover-copy">
                    <span className="truncate">{row.title}</span>
                    <time>
                      {timestamp(row.created, data.preferences.timezone)}
                    </time>
                  </div>
                  {!row.read && <i aria-label="未读" />}
                </button>
              ))}
              {inbox.hasNextPage && (
                <div className="p-2 text-center">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={inbox.isFetchingNextPage}
                    onClick={() => void inbox.fetchNextPage()}
                  >
                    {inbox.isFetchingNextPage ? "加载中…" : "加载更多"}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
