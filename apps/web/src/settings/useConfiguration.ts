import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { action, api, flash, type Item } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { useAutomation } from "../api/queries";
import type { Workspace } from "../main";
export const json = (value: any) => JSON.stringify(value, null, 2);
const defaults = {
  rule: {
    parent: "root",
    on: "message.received",
    root: { type: "sequence", children: [] },
  },
  skill: { description: "" },
};
export type ConfigurationKind = keyof typeof defaults | "mcp" | "history";
export function useConfiguration({
  data,
  chat,
  panel,
  kind,
}: Workspace & { kind: ConfigurationKind }) {
  const advanced = panel === "advanced";
  const [draft, edit] = useState<any>(),
    [result, set] = useState<unknown>(),
    [busy, lock] = useState(false);
  const automation = useAutomation(kind !== "history");
  const { data: history } = useQuery({
    queryKey: queryKeys.treeHistory(),
    queryFn: () => api<Item[]>("tree/history"),
    enabled: kind === "history",
  });
  const entries: Item[] = {
    rule: automation.data?.rules ?? [],
    skill: automation.data?.skills ?? [],
    mcp: automation.data?.connectors ?? [],
    history: history ?? [],
  }[kind];
  const rows =
    kind === "history"
      ? entries.filter((row) => row.conversationId === chat.id)
      : entries;
  async function run<T = Item>(
    op: string,
    row: Item,
    args?: Record<string, unknown>,
  ): Promise<T | undefined> {
    lock(true);
    try {
      const response = await action<T>(chat.id, kind + "." + op, {
        id: row.id,
        expectedRevision: row.revision,
        ...args,
      });
      set(op === "test" && kind === "rule" ? response : null);
      if (op === "trial" || (kind === "rule" && op === "test"))
        return response;
      flash("已完成");
      return response;
    } finally {
      lock(false);
    }
  }
  async function open(row?: Item) {
    if (kind === "history" || kind === "mcp") return;
    let source = row?.spec || defaults[kind];
    if (row && kind === "skill") {
      const { description, program, test, check, examples } = await api<Record<string, unknown>>(
        "skills/" + row.id,
      );
      source = { description, program, test, check, examples };
    }
    edit({
      id: row?.id,
      title: row?.title,
      revision: row?.revision,
      source: json(source),
    });
    set(null);
  }
  return {
    data,
    chat,
    advanced,
    draft,
    edit,
    result,
    set,
    busy,
    rows,
    kind,
    run,
    open,
  };
}
export type ConfigurationState = ReturnType<typeof useConfiguration>;
