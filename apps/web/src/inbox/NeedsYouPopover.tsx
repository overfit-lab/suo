import { useState } from "react";
import {
  ArrowUpRight,
  BellRing,
  Check,
  CircleHelp,
  NotebookPen,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  action,
  api,
  botDisplayName,
  chatDisplayTitle,
  flash,
  refresh,
  type Item,
} from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import type { Workspace } from "../main";

export function NeedsYouPopover({ work }: { work: Workspace }) {
  const { data, go, show } = work;
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const approvals = data.approvals ?? [];
  const waitingTasks = data.waitingTasks ?? [];
  const pendingMemories = data.pendingMemories ?? [];
  const total =
    approvals.length + waitingTasks.length + pendingMemories.length;

  if (total === 0) return null;

  const chatTitle = (conversationId: string) => {
    const found = data.conversations.find((c) => c.id === conversationId);
    return found
      ? chatDisplayTitle(found, data.preferences)
      : botDisplayName(data.preferences);
  };

  async function resolveApproval(row: Item, allow: boolean) {
    setBusyId(row.id);
    try {
      await api(`approvals/${row.id}/decision`, {
        allow,
        scope: "once",
        hash: row.hash,
        expectedRevision: row.revision,
      });
      flash(allow ? "已批准操作" : "已拒绝操作");
    } finally {
      void refresh(
        keysForDomains("shell", "inbox", "inboxPopover", "work", "automation"),
      );
      setBusyId(null);
    }
  }

  async function resolveMemory(
    row: (typeof pendingMemories)[number],
    op: "confirm" | "dismiss",
  ) {
    setBusyId(row.id);
    try {
      await action(row.conversationId, `memory.${op}`, {
        id: row.id,
        expectedRevision: row.revision,
      });
      flash(op === "confirm" ? "已确认记忆" : "已放弃修订");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="plain"
          size="plain"
          className="pill-island status-pill attention needs-you-trigger"
          aria-label={`待你处理，共 ${total} 项`}
          aria-expanded={open}
        >
          <span className="status-dot" aria-hidden="true" />
          <BellRing className="needs-you-icon" aria-hidden="true" />
          <span className="needs-you-label">待你处理</span>
          <span className="needs-you-count">{total}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="topbar-popover needs-you-popover"
      >
        <div className="topbar-popover-header">
          <span>待你处理 ({total})</span>
        </div>
        <div className="topbar-popover-list needs-you-list">
          {approvals.length > 0 && (
            <div className="needs-you-section">
              <div className="needs-you-section-title">
                <ShieldAlert aria-hidden="true" />
                <span>待审批 ({approvals.length})</span>
              </div>
              {approvals.map((row) => (
                <div key={row.id} className="needs-you-item">
                  <div className="needs-you-item-copy">
                    <span className="truncate">{row.title}</span>
                    <small>{chatTitle(row.conversationId)}</small>
                  </div>
                  <div className="needs-you-item-actions">
                    <Button
                      size="xs"
                      disabled={busyId === row.id}
                      onClick={() => void resolveApproval(row, true)}
                    >
                      <Check />
                      批准
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busyId === row.id}
                      onClick={() => void resolveApproval(row, false)}
                    >
                      <X />
                      拒绝
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="前往对话"
                      onClick={() => {
                        setOpen(false);
                        go(row.conversationId);
                      }}
                    >
                      <ArrowUpRight />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {waitingTasks.length > 0 && (
            <div className="needs-you-section">
              <div className="needs-you-section-title">
                <CircleHelp aria-hidden="true" />
                <span>等待回复 ({waitingTasks.length})</span>
              </div>
              {waitingTasks.map((task) => (
                <button
                  type="button"
                  key={task.id}
                  className="inbox-popover-item"
                  onClick={() => {
                    setOpen(false);
                    void show("tasks", undefined, task.id);
                  }}
                >
                  <div className="inbox-popover-copy">
                    <span className="truncate">{task.title}</span>
                    {task.question && (
                      <small className="truncate">{task.question}</small>
                    )}
                  </div>
                  <ArrowUpRight className="size-3.5 text-muted-foreground shrink-0 mt-0.5" />
                </button>
              ))}
            </div>
          )}
          {pendingMemories.length > 0 && (
            <div className="needs-you-section">
              <div className="needs-you-section-title">
                <NotebookPen aria-hidden="true" />
                <span>待确认记忆 ({pendingMemories.length})</span>
              </div>
              {pendingMemories.map((row) => {
                const isRevision = row.pendingContent !== undefined;
                const preview = isRevision ? row.pendingContent! : row.content;
                return (
                  <div key={row.id} className="needs-you-item">
                    <div className="needs-you-item-copy">
                      <span className="truncate">
                        {isRevision ? "修订 · " : ""}
                        {row.name || preview}
                      </span>
                      <small className="truncate">{preview}</small>
                    </div>
                    <div className="needs-you-item-actions">
                      <Button
                        size="xs"
                        disabled={busyId === row.id}
                        onClick={() => void resolveMemory(row, "confirm")}
                      >
                        <Check />
                        确认
                      </Button>
                      {isRevision && (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busyId === row.id}
                          onClick={() => void resolveMemory(row, "dismiss")}
                        >
                          <X />
                          放弃
                        </Button>
                      )}
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label="前往记忆库"
                        onClick={() => {
                          setOpen(false);
                          void show("memory");
                        }}
                      >
                        <ArrowUpRight />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
