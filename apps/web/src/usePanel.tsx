import { entriesBetween } from "../../../packages/contracts/calendar";
import { useState } from "react";
import { DateTime } from "luxon";

import { ended, timestamp, type Item } from "./api";
import type { Workspace } from "./main";
export function usePanel(work: Workspace) {
  const { chat, data, go, panel, edit, show } = work;
  const [value, set] = useState("");
  const selected = (
    panel === "任务" ? data.tasks : panel === "日程" ? data.schedules : []
  ).find((r) => r.id === work.item);
  const [done, archive] = useState(() => (selected ? ended(selected) : false));
  const zone = data.preferences.timezone;
  const [date, selectDate] = useState<DateTime>(() =>
    panel === "日程" && selected
      ? DateTime.fromMillis(selected.at, { zone })
      : DateTime.now().setZone(zone),
  );
  const [allDays, setAllDays] = useState(false);
  const calendar = panel === "日程";
  const [deleted, setDeleted] = useState(selected?.status === "deleted");
  const from = date.startOf("day");
  const schedules = calendar
    ? deleted
      ? data.schedules
          .filter((r) => r.status === "deleted")
          .sort((a, b) => b.removedOrder - a.removedOrder)
      : allDays
        ? data.schedules
            .filter((r) => r.status !== "deleted")
            .map(
              (r) =>
                ({
                  ...r,
                  until: r.until ? r.at + r.until - r.start : undefined,
                  outcome: data.occurrences.find(
                    (o) => o.at === r.at && o.scheduleId === r.id,
                  )?.outcome,
                }) as Item,
            )
        : entriesBetween(
            data.schedules,
            +from,
            +from.plus({ days: 1 }),
            data.occurrences,
          ).map(
            (r) =>
              ({
                ...r,
                status: r.at <= r.doneThrough ? "done" : "active",
              }) as Item,
          )
    : [];
  const submit: Record<string, string> = {
    任务: "task.add",
    日程: "remind",
    记忆: "memory.add",
    话题: "topic.new",
  };
  const group: Record<string, Item[]> = {
    任务: data.tasks,
    日程: data.schedules.slice().sort((left, right) => left.at - right.at),
    文件: data.files,
    已归档: data.chats.filter((row) => row.archived),
    话题: data.topics,
  };
  const split = !!submit[panel] && !calendar;
  const rows = (calendar ? schedules : group[panel] || [])
    .filter((row) => !["话题", "文件"].includes(panel) || row.chat === chat.id)
    .filter(
      (row) =>
        !["任务", "日程"].includes(panel) ||
        (calendar && deleted) ||
        done === ended(row),
    );
  const title = (id: string) =>
    data.chats.find((row) => row.id === id)?.title || "聊天已删除";
  const time = (ms: number) => timestamp(ms, data.preferences.timezone);
  const { preferences } = data;
  const agent = chat.backend || preferences["agent.default"];
  const workers =
    agent.startsWith("pi/") && data.keys.includes(agent.split("/")[1])
      ? [agent, ...data.workerBackends]
      : data.workerBackends;
  return {
    work,
    chat,
    data,
    go,
    panel,
    edit,
    show,
    value,
    set,
    done,
    archive,
    zone,
    date,
    selectDate,
    deleted,
    setDeleted,
    allDays,
    setAllDays,
    calendar,
    submit,
    group,
    split,
    rows,
    title,
    time,
    preferences,
    agent,
    workers,
  };
}
export type PanelState = ReturnType<typeof usePanel>;
