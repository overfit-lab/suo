import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { action, api, flash, type Item } from "./api";
import type { Workspace } from "./main";
export const json = (value: any) => JSON.stringify(value, null, 2);
const defaults = [
  {
    parent: "root",
    on: "message.received",
    root: { type: "sequence", children: [] },
  },
  { description: "" },
  { transport: "stdio", command: "", args: [] },
];
export { eventNames } from "../../../packages/contracts/policies";
export function useAutomation({
  data,
  chat,
  panel,
  show,
  openChild,
  fixedTab,
}: Workspace & { fixedTab?: 1 | 2 }) {
  const advanced = panel === "高级配置";
  const [trigger, setTrigger] = useState("message.received");
  const [trial, setTrial] = useState<{ id: string; input: unknown }>();
  const [tab, switchTo] = useState<number>(fixedTab ?? 0),
    [draft, edit] = useState<any>(),
    [result, set] = useState<any>(),
    [proof, verify] = useState<any>(),
    [busy, lock] = useState(false);
  const { data: history } = useQuery({
    queryKey: ["tree-history", data.cursor],
    queryFn: () => api<Item[]>("tree/history"),
    enabled: tab === 3,
  });
  const rows: Item[] = [
    data.rules,
    data.skills,
    data.connectors,
    history || [],
  ][tab].filter((row: Item) => tab === 0 || tab === 2 || row.chat === chat.id);
  const kind = ["rule", "skill", "mcp"][tab];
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
        op === "test" && tab === 0
          ? response
          : op === "verify"
            ? response.result
            : op === "test" && tab === 1
              ? response.tested
              : null,
      );
      if (op === "confirm") setTrial(undefined);
      flash(
        op === "test" && tab === 1 && !response.tested?.ok
          ? "技能自测未通过，请让梭检查这个技能。"
          : "已完成",
      );
    } finally {
      lock(false);
    }
  }
  async function open(row?: Item) {
    let source = row?.spec || defaults[tab];
    if (row && tab === 1) {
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
    panel,
    show,
    openChild,
    fixedTab,
    advanced,
    trigger,
    setTrigger,
    trial,
    setTrial,
    tab,
    switchTo,
    draft,
    edit,
    result,
    set,
    proof,
    verify,
    busy,
    history,
    rows,
    kind,
    run,
    open,
  };
}
export type AutomationState = ReturnType<typeof useAutomation>;
