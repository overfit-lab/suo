import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { treeCommits } from "../../../packages/behavior/versions.ts";
import { api } from "./api";
import { Button } from "./components/ui/button";
import type { Model } from "./treeModel";

function DiffView({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  return (
    <pre className="bt-diff" tabIndex={0} aria-label="提交差异">
      {lines.map((line, index) => {
        const tone = line.startsWith("+") && !line.startsWith("+++")
          ? "add"
          : line.startsWith("-") && !line.startsWith("---")
            ? "del"
            : line.startsWith("@@")
              ? "hunk"
              : undefined;
        return (
          <span key={index} className="bt-diff-line" data-diff={tone}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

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
    <div className="bt-history-drawer" role="region" aria-label="版本历史">
      <div className="bt-commit-list">
        {history.isError ? (
          <Button variant="ghost" onClick={() => history.refetch()}>
            重新加载
          </Button>
        ) : (
          !rows.length && (
            <p className="bt-muted">
              {history.isPending ? "加载中…" : "暂无版本记录"}
            </p>
          )
        )}
        {rows.map((row) => (
          <button
            type="button"
            key={row.sha}
            className="bt-commit-row"
            aria-pressed={row.sha === current}
            onClick={() => select(row.sha)}
          >
            <span className="bt-commit-title">
              {row.operation === "delete" ? "删除" : "保存"} ·{" "}
              {model.byId.get(row.id)?.title || "自定义节点"}
            </span>
            <small>
              {row.sha.slice(0, 8)} ·{" "}
              {new Date(row.date).toLocaleString("zh-CN")}
            </small>
          </button>
        ))}
        {history.hasNextPage && (
          <Button
            size="sm"
            variant="ghost"
            disabled={history.isFetchingNextPage}
            onClick={() => history.fetchNextPage()}
          >
            加载更早提交
          </Button>
        )}
      </div>
      {current && (
        <section className="bt-section">
          <h3>变更详情</h3>
          {detail.isError ? (
            <p className="bt-muted">读取差异失败</p>
          ) : (
            <DiffView diff={detail.data?.diff ?? ""} />
          )}
        </section>
      )}
    </div>
  );
}
