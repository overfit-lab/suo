import { useQuery } from "@tanstack/react-query";
import { api, type MemoryItem } from "../api/api";
import { queryKeys } from "../api/queryKeys";

export function useMemoryCatalog(chat: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.memoryIndex(chat),
    queryFn: () => api<MemoryItem[]>(`memory/${chat}/index`),
    enabled,
  });
}

export function MemoryCount({ chat }: { chat: string }) {
  const { data } = useMemoryCatalog(chat);
  return data ? `${data.length} 条` : null;
}
