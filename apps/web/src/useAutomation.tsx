import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { action, api, flash, type Item } from "./api";
import type { Workspace } from "./main";
import { availableSkills } from "./treeDraft";
export const json = (value: any) => JSON.stringify(value, null, 2);
const samples = [
  {
    parent: "root",
    on: "message.received",
    root: { type: "sequence", children: [] },
  },
  {
    description: "计算含税金额",
    program:
      'export function main({row:{amount}}) {\n  return {status:"ok",data:{total: Math.round(amount * 106) / 100}}\n}',
    test: `import {main as run} from './program.mjs'\nexport function main() { return run({row:{amount:100}}).data.total === 106 }`,
    examples: [
      {
        input: { row: { amount: 100 } },
        expected: { status: "ok", data: { total: 106 } },
      },
    ],
  },
  { transport: "stdio", command: "", args: [] },
];
export { eventNames } from "../../../packages/contracts/policies";
export function useAutomation({
  data,
  chat,
  panel,
  show,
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
  const sources = data.projects.filter(
    (row) => row.ownerChat === chat.id && row.watch,
  );
  const programs = availableSkills(data.skills, chat.id);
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
          ? "示例未通过，请让梭检查这个技能。"
          : "已完成",
      );
    } finally {
      lock(false);
    }
  }
  async function open(row?: Item) {
    let source = row?.spec || samples[tab];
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
    sources,
    programs,
    kind,
    run,
    open,
  };
}
export type AutomationState = ReturnType<typeof useAutomation>;
