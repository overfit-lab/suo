import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Item, timestamp } from "./api";
import { Button } from "./components/ui/button";

import { MemoryControls } from "./MemoryControls";
import { stateLabels } from "../../../packages/contracts/labels";
import { memoryLabels } from "../../../packages/contracts/policies";
import type { Workspace } from "./main";

export function useMemoryCatalog(chat: string, cursor: number, enabled = true) {
  return useQuery({
    queryKey: ["memory-index", chat, cursor],
    queryFn: () => api<Item[]>(`memory/${chat}/index`),
    enabled,
  });
}
export function MemoryCount({
  chat,
  cursor,
}: {
  chat: string;
  cursor: number;
}) {
  const { data } = useMemoryCatalog(chat, cursor);
  return data ? `${data.length} 条` : null;
}
export function MemoryList({
  chat,
  data,
  search,
  status,
}: Workspace & { search: string; status: string }) {
  const [page, select] = useState(0);
  const size = 20;
  const { data: result, isError } = useQuery({
    queryKey: ["memory", chat.id, data.cursor, search, status, page],
    queryFn: () =>
      api<{ total: number; items: Item[]; invalidFiles: number }>(
        `memory/${chat.id}?q=${encodeURIComponent(search)}${status ? "&status=" + status : ""}&offset=${page * size}&limit=${size}`,
      ),
  });
  useEffect(() => {
    if (result && page && page * size >= result.total)
      select(Math.max(0, Math.ceil(result.total / size) - 1));
  }, [result, page]);
  return (
    <div className="memory-stack">
      {!result && !isError && <small role="status">正在读取记忆…</small>}
      {result?.total === 0 && (
        <p className="library-empty">
          {search || status
            ? "没有匹配的记忆，试试其他关键词或状态。"
            : "添加第一条记忆，记录偏好或常用信息。"}
        </p>
      )}
      {isError && <p role="alert">读取记忆失败，请刷新后重试。</p>}
      {result && (
        <>
          {result.invalidFiles > 0 && (
            <p role="alert">
              有 {result.invalidFiles} 个记忆文件需要检查格式。
            </p>
          )}
          <div className="row">
            <small>共 {result.total} 条</small>
            {page > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => select(page - 1)}
              >
                上一页
              </Button>
            )}
            {result.total > (page + 1) * size && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => select(page + 1)}
              >
                下一页
              </Button>
            )}
          </div>
          {result.items.map((row) => (
            <section key={row.id}>
              <div className="row">
                <strong className="whitespace-pre-wrap">{row.title}</strong>
                <span>{stateLabels[row.status]}</span>
              </div>
              <small>
                {row.name && `${row.name} · `}
                {memoryLabels[row.scope]} ·{" "}
                {timestamp(row.updated, data.preferences.timezone)}
              </small>
              <div className="row flex-wrap">
                <MemoryControls chat={chat} row={row} />
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
