import { useQuery } from "@tanstack/react-query";
import { api, type Item } from "./api";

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
