import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { treeCommits } from "../../../packages/behavior/versions.ts";
import { api } from "./api";
import { Button } from "./components/ui/button";
import type { Model } from "./treeModel";

export function TreeHistory({
  model,
  cursor,
}: {
  model: Model;
  cursor: number;
}) {
  const [sha, select] = useState("");
  const history = useInfiniteQuery({
    queryKey: ["tree-commits", cursor],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<ReturnType<typeof treeCommits>>(`tree/commits?offset=${pageParam}`),
    getNextPageParam: (page) => page.nextOffset,
  });
  const rows = history.data?.pages.flatMap((page) => page.commits) ?? [];
  const current = sha || rows[0]?.sha;
  const detail = useQuery({
    queryKey: ["tree-diff", current],
    enabled: !!current,
    queryFn: () => api<{ diff: string }>(`tree/commits/${current}`),
  });
  return (
    <div className="bt-history" role="region" aria-label="版本历史">
      <div>
        {history.isError ? (
          <Button variant="ghost" onClick={() => history.refetch()}>
            重新加载
          </Button>
        ) : (
          !rows.length && (
            <small>{history.isPending ? "加载中…" : "暂无提交"}</small>
          )
        )}
        {rows.map((row) => (
          <button
            key={row.sha}
            aria-pressed={row.sha === current}
            onClick={() => select(row.sha)}
          >
            {row.operation === "delete" ? "删除" : "保存"} ·{" "}
            {model.byId.get(row.id)?.title || "自定义节点"}
            <small>
              {row.sha.slice(0, 10)} ·{" "}
              {new Date(row.date).toLocaleString("zh-CN")}
            </small>
          </button>
        ))}
        {history.hasNextPage && (
          <Button
            variant="ghost"
            disabled={history.isFetchingNextPage}
            onClick={() => history.fetchNextPage()}
          >
            加载更早提交
          </Button>
        )}
      </div>
      <pre tabIndex={0} aria-label="提交差异">
        {detail.isError ? "读取差异失败" : detail.data?.diff}
      </pre>
    </div>
  );
}
