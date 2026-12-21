import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCheck, Inbox as Tray, ShieldAlert, Trash2 } from "lucide-react";
import { action, api, timestamp, type Item } from "./api";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./components/ui/popover";
import { IconButton } from "./components/Actions";
import type { Workspace } from "./main";

export function InboxPopover({
  work,
  open,
  onOpenChange,
}: {
  work: Workspace;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data, chat, go, openChild } = work;
  const { total, unread } = data.inbox;
  const readCount = Math.max(0, total - unread);
  const badgeCount = unread + data.approvals.length;
  const inbox = useQuery({
    queryKey: ["inbox-popover", data.cursor],
    queryFn: () =>
      api<{ rows: Item[]; next: string | null }>("inbox?filter=active"),
    enabled: open,
  });
  const items = inbox.data?.rows ?? [];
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
      onOpenChange(false);
      openChild("收件箱", row.id);
    };
    if (row.read) navigate();
    else mutate({ op: "read", row }, { onSuccess: navigate });
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <IconButton
          label="打开收件箱"
          className="capsule-nav"
          aria-expanded={open}
        >
          <Tray />
          {!!badgeCount && <span className="capsule-dot" aria-hidden="true" />}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="topbar-popover inbox-popover"
      >
        <div className="topbar-popover-header">
          <span>收件箱</span>
          {total > 0 && (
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
          {data.approvals.map((row) => (
            <button
              type="button"
              key={row.id}
              className="inbox-popover-item is-approval"
              onClick={() => {
                onOpenChange(false);
                go(row.chat);
              }}
            >
              <ShieldAlert className="size-3.5 shrink-0" />
              <div className="inbox-popover-copy">
                <span className="truncate">{row.title}</span>
                <time>
                  等待确认 · {timestamp(row.created, data.preferences.timezone)}
                </time>
              </div>
            </button>
          ))}
          {inbox.isPending ? (
            <p className="topbar-popover-empty" role="status">
              正在读取通知…
            </p>
          ) : !items.length && !data.approvals.length ? (
            <p className="topbar-popover-empty">暂无通知</p>
          ) : (
            items.slice(0, 15).map((row) => (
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
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
