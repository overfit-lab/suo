import { useEffect, useState, useDeferredValue } from "react";
import { useQuery } from "@tanstack/react-query";
import { NotebookPen, Plus, Search, X } from "lucide-react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { stateLabels } from "../../../../packages/contracts/labels";
import { api, type MemoryItem } from "../api/api";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { MemoryEditor } from "./MemoryEditor";
import { MemoryCard } from "./MemoryDetail";
import { queryKeys } from "../api/queryKeys";
import type { PanelState } from "../shell/usePanel";
import "./library.css";

export function Library(state: PanelState) {
  const { title, chat, work } = state;
  const { data } = work;
  const [term, setTerm] = useState("");
  const search = useDeferredValue(term.trim());
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);

  const size = 20;
  const { data: result, isError } = useQuery({
    queryKey: queryKeys.memory(chat.id, search, status, page),
    queryFn: () =>
      api<{ total: number; items: MemoryItem[]; invalidFiles: number }>(
        `memory/${chat.id}?q=${encodeURIComponent(search)}${status ? "&status=" + status : ""}&offset=${page * size}&limit=${size}`,
      ),
  });

  useEffect(() => {
    setPage(0);
  }, [search, status]);

  useEffect(() => {
    if (result && page && page * size >= result.total)
      setPage(Math.max(0, Math.ceil(result.total / size) - 1));
  }, [result, page]);

  const items = result?.items ?? [];
  const options = ["proposed", "confirmed", "archived"].map((key) => [
    key,
    stateLabels[key],
  ]);

  return (
    <div className="library" data-suo-slot="library">
      <header className="library-header">
        <div className="library-heading">
          <h1>{title}</h1>
          <small>当前聊天 · {chat.title}</small>
        </div>
        <Button
          aria-expanded={creating}
          variant={creating ? "outline" : "default"}
          onClick={() => setCreating((open) => !open)}
        >
          {creating ? (
            <>
              <X />
              收起
            </>
          ) : (
            <>
              <Plus />
              添加{title}
            </>
          )}
        </Button>
      </header>

      {creating && (
        <div className="memory-editor-card">
          <MemoryEditor
            chat={chat}
            onCancel={() => setCreating(false)}
            onSaved={() => {
              setCreating(false);
              setTerm("");
              setStatus("");
            }}
          />
        </div>
      )}

      <div className="library-tools">
        <div className="library-search">
          <Search aria-hidden="true" />
          <Input
            type="search"
            maxLength={500}
            aria-label={"查找" + title}
            placeholder="查找名称或内容"
            value={term}
            onValueChange={setTerm}
          />
        </div>
        <SegmentedControl
          className="library-filter-group"
          aria-label={title + "状态"}
          value={status || "all"}
          onValueChange={(next) => setStatus(next === "all" ? "" : (next ?? ""))}
        >
          <SegmentedControlIndicator />
          {[["all", "全部"], ...options].map(([key, label]) => (
            <SegmentedControlItem key={key} value={key}>
              {label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      {result && result.invalidFiles > 0 && (
        <p className="memory-warning" role="alert">
          有 {result.invalidFiles} 个记忆文件需要检查格式。
        </p>
      )}

      {!result && !isError && <small role="status">正在读取记忆…</small>}
      {isError && <p role="alert">读取记忆失败，请刷新后重试。</p>}

      {result && result.total === 0 && !creating && (
        <Empty className="library-empty">
          <NotebookPen aria-hidden="true" />
          <EmptyDescription>
            {search || status
              ? "没有匹配的记忆，试试其他关键词或状态。"
              : "记录你的长期偏好、项目约束或常用背景，支持完整 Markdown。"}
          </EmptyDescription>
        </Empty>
      )}

      {result && result.total > 0 && (
        <div className="memory-feed" data-suo-slot="memory-feed">
          <div className="memory-summary">
            <small>共 {result.total} 条</small>
            <div className="memory-pager">
              {page > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage(page - 1)}
                >
                  上一页
                </Button>
              )}
              {result.total > (page + 1) * size && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage(page + 1)}
                >
                  下一页
                </Button>
              )}
            </div>
          </div>
          {items.map((row) => (
            <MemoryCard
              key={row.id}
              chat={chat}
              row={row}
              timezone={data.preferences.timezone}
            />
          ))}
        </div>
      )}
    </div>
  );
}
