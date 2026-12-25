import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { treeCommits } from "../../../../packages/behavior/versions.ts";
import { action, api, flash, refresh } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import { confirmChoice } from "../components/Decision";
import { LIFE_CONVERSATION } from "./treeDraft";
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

function commitTitle(
  row: { operation?: string; id?: string },
  model: Model,
) {
  if (row.operation === "restore")
    return row.id === "default" ? "恢复默认行为树" : "恢复历史版本";
  const target = model.byId.get(row.id ?? "")?.title || "自定义节点";
  return `${row.operation === "delete" ? "删除" : "保存"} · ${target}`;
}

export function TreeHistory({
  model,
  revision,
  onRestored,
}: {
  model: Model;
  revision: number;
  onRestored: () => Promise<unknown>;
}) {
  const [sha, select] = useState("");
  const [busy, setBusy] = useState(false);
  const history = useInfiniteQuery({
    queryKey: queryKeys.treeCommits(),
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      api<ReturnType<typeof treeCommits>>(`tree/commits?offset=${pageParam}`),
    getNextPageParam: (page) => page.nextOffset,
  });
  const rows = history.data?.pages.flatMap((page) => page.commits) ?? [];
  const current = sha || rows[0]?.sha;
  const detail = useQuery({
    queryKey: queryKeys.treeDiff(current),
    enabled: !!current,
    queryFn: () => api<{ diff: string }>(`tree/commits/${current}`),
  });

  async function change(
    op: "tree.restore" | "tree.reset",
    message: string,
    options: Parameters<typeof confirmChoice>[1],
    args: Record<string, unknown> = {},
  ) {
    if (busy || !(await confirmChoice(message, options))) return;
    setBusy(true);
    try {
      await action(LIFE_CONVERSATION, op, { ...args, expectedRevision: revision });
      select("");
      refresh([queryKeys.treeCommits(), queryKeys.treeDiff()]);
      await onRestored();
      flash("已恢复");
    } catch {
      await onRestored();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bt-history-drawer" role="region" aria-label="版本历史">
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          change(
            "tree.reset",
            "内置节点和触发条件将恢复为默认设置，自定义规则保留。此操作会记入版本历史，可再次恢复。",
            { title: "恢复默认行为树？", accept: "恢复默认" },
          )
        }
      >
        恢复默认行为树
      </Button>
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
              {commitTitle(row, model)}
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
          {current !== rows[0]?.sha && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                change(
                  "tree.restore",
                  "行为树和自定义规则将回到这个版本保存时的状态。此操作会记入版本历史，可再次恢复。",
                  { title: "恢复到这个版本？", accept: "恢复" },
                  { sha: current },
                )
              }
            >
              恢复到此版本
            </Button>
          )}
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
