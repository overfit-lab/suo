import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { action, api, flash, type Item } from "./api";
import type { Workspace } from "./main";
export const json = (value: any) => JSON.stringify(value, null, 2);
const defaults = {
  rule: {
    parent: "root",
    on: "message.received",
    root: { type: "sequence", children: [] },
  },
  skill: { description: "" },
  mcp: { transport: "stdio", command: "", args: [] },
};
export type ConfigurationKind = keyof typeof defaults | "history";
export function useConfiguration({
  data,
  chat,
  panel,
  kind,
}: Workspace & { kind: ConfigurationKind }) {
  const advanced = panel === "高级配置";
  const [trial, setTrial] = useState<{ id: string; input: unknown }>();
  const [draft, edit] = useState<any>(),
    [result, set] = useState<any>(),
    [proof, verify] = useState<any>(),
    [busy, lock] = useState(false);
  const { data: history } = useQuery({
    queryKey: ["tree-history", data.cursor],
    queryFn: () => api<Item[]>("tree/history"),
    enabled: kind === "history",
  });
  const entries: Item[] = {
    rule: data.rules,
    skill: data.skills,
    mcp: data.connectors,
    history: history ?? [],
  }[kind];
  const rows =
    kind === "skill" || kind === "history"
      ? entries.filter((row) => row.chat === chat.id)
      : entries;
  async function run(op: string, row: Item, args?: any) {
    lock(true);
    try {
      const response = await action(chat.id, kind + "." + op, {
        id: row.id,
        expectedRevision: row.revision,
        ...args,
      });
      if (op === "verify") verify({ id: row.id, run: response.run });
      else verify(null);
      set(
        op === "test" && kind === "rule"
          ? response
          : op === "verify"
            ? response.result
            : op === "test" && kind === "skill"
              ? response.tested
              : null,
      );
      if (op === "confirm") setTrial(undefined);
      if (kind === "skill" && op === "test" && response.tested?.ok) return;
      flash(
        op === "test" && kind === "skill" && !response.tested?.ok
          ? "技能自测未通过，请让梭检查这个技能。"
          : "已完成",
      );
    } finally {
      lock(false);
    }
  }
  async function open(row?: Item) {
    if (kind === "history") return;
    let source = row?.spec || defaults[kind];
    if (row && kind === "skill") {
      const { description, program, test, check, examples } = await api(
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
    verify(null);
  }
  return {
    data,
    chat,
    advanced,
    trial,
    setTrial,
    draft,
    edit,
    result,
    set,
    proof,
    verify,
    busy,
    rows,
    kind,
    run,
    open,
  };
}
export type ConfigurationState = ReturnType<typeof useConfiguration>;
