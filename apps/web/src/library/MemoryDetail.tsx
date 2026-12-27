import { useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Check,
  Flame,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  X,
} from "lucide-react";
import { action, timestamp, type Item, type MemoryItem } from "../api/api";
import { Button } from "../components/ui/button";
import { confirmAction } from "../components/Decision";
import { Reply } from "../chat/Reply";
import { MemoryEditor } from "./MemoryEditor";
import { stateLabels } from "../../../../packages/contracts/labels";
import { memoryLabels } from "../tree/treeNames";

export function MemoryCard({
  chat,
  row,
  timezone,
}: {
  chat: Item;
  row: MemoryItem;
  timezone?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  if (editing) {
    return (
      <div className="memory-editor-card">
        <MemoryEditor
          chat={chat}
          row={row}
          onCancel={() => setEditing(false)}
          onSaved={() => setEditing(false)}
        />
      </div>
    );
  }

  const canPin = row.status === "confirmed" && row.scope !== "scoped";

  async function run(op: string, fields = {}) {
    setBusy(true);
    try {
      await action(chat.id, `memory.${op}`, {
        id: row.id,
        expectedRevision: row.revision,
        ...fields,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      className="memory-card"
      data-suo-slot="memory-card"
      data-pinned={row.pinned ? "true" : undefined}
    >
      <header className="memory-card-head">
        <div className="memory-card-tags">
          {row.name && <strong className="memory-name">{row.name}</strong>}
          <span className="memory-scope-pill">{memoryLabels[row.scope]}</span>
          {row.pinned && (
            <span className="memory-tier-pill is-pinned">
              <Pin aria-hidden="true" />
              常驻
            </span>
          )}
          {!row.pinned && row.status === "confirmed" && row.tier === "hot" && (
            <span className="memory-tier-pill is-hot">
              <Flame aria-hidden="true" />
              热区
            </span>
          )}
          {row.status !== "confirmed" && (
            <small
              data-suo-slot="row-status"
              data-status={row.status === "proposed" ? "active" : undefined}
            >
              {stateLabels[row.status]}
            </small>
          )}
          {row.status === "confirmed" && row.pendingContent && (
            <small data-suo-slot="row-status" data-status="active">
              待确认修订
            </small>
          )}
          {row.expiresAt !== undefined && (
            <span className="memory-scope-pill">
              有效期至 {timestamp(row.expiresAt, timezone)}
            </span>
          )}
        </div>
        <time
          className="memory-time"
          dateTime={new Date(row.updated).toISOString()}
        >
          {timestamp(row.updated, timezone)}
          {row.recallCount > 0 ? ` · 召回 ${row.recallCount} 次` : ""}
        </time>
      </header>
      <div className="memory-card-body">
        <Reply text={row.content} />
      </div>
      {row.pendingContent && (
        <div className="memory-pending-revision" data-suo-slot="memory-pending">
          <div className="memory-pending-head">
            <span>建议修订为</span>
            <div className="memory-pending-actions">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void run("confirm")}
              >
                <Check />
                确认修订
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void run("dismiss")}
              >
                <X />
                放弃修订
              </Button>
            </div>
          </div>
          <div className="memory-pending-body">
            <Reply text={row.pendingContent} />
          </div>
        </div>
      )}
      <footer className="memory-card-foot">
        {row.status === "proposed" && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void run("confirm")}
          >
            <Check />
            确认
          </Button>
        )}
        {row.status === "confirmed" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setEditing(true)}
          >
            <Pencil />
            编辑
          </Button>
        )}
        {canPin && (
          <Button
            size="sm"
            variant={row.pinned ? "outline" : "ghost"}
            disabled={busy}
            onClick={() => void run(row.pinned ? "unpin" : "pin")}
          >
            {row.pinned ? <PinOff /> : <Pin />}
            {row.pinned ? "取消常驻" : "设为常驻"}
          </Button>
        )}
        {row.status !== "proposed" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(row.status === "archived" ? "restore" : "archive")
            }
          >
            {row.status === "archived" ? <ArchiveRestore /> : <Archive />}
            {row.status === "archived" ? "恢复" : "归档"}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="red memory-forget-btn"
          disabled={busy}
          onClick={() => confirmAction("忘记这条记忆？", () => run("forget"))}
        >
          <Trash2 />
          忘记
        </Button>
      </footer>
    </article>
  );
}
