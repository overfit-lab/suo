import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Item, timestamp } from "./api";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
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
export function MemoryList({ chat, data }: Workspace) {
  const [term, setTerm] = useState("");
  const search = useDeferredValue(term.trim());
  const [page, select] = useState(0);
  const size = 20;
  const { data: result, isError } = useQuery({
    queryKey: ["memory", chat.id, data.cursor, search, page],
    queryFn: () =>
      api<{ total: number; items: Item[]; invalidFiles: number }>(
        `memory/${chat.id}?q=${encodeURIComponent(search)}&offset=${page * size}&limit=${size}`,
      ),
  });
  return (
    <div className="page-list">
      <Input
        aria-label="查找记忆"
        placeholder="查找名称或内容"
        value={term}
        onChange={(e) => {
          setTerm(e.target.value);
          select(0);
        }}
      />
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
                <strong>{row.title}</strong>
                <small>{stateLabels[row.status]}</small>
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
