import { entriesBetween } from "../../../packages/contracts/calendar";
import { useState } from "react";
import { DateTime } from "luxon";

import { ended, timestamp, type Item } from "./api";
import { useCalendar, useLibrary, useWork } from "./queries";
import type { Workspace } from "./main";
export function usePanel(work: Workspace) {
  const { chat, data, go, panel, edit, show } = work;
  const workData = useWork(panel === "任务").data;
  const calendarData = useCalendar(panel === "日程").data;
  const libraryData = useLibrary(panel === "文件" || panel === "任务").data;
  const allTasks = workData?.tasks ?? [];
  const allSchedules = calendarData?.schedules ?? [];
  const allOccurrences = calendarData?.occurrences ?? [];
  const allFiles = libraryData?.files ?? [];
  const [value, set] = useState("");
  const selected = (
    panel === "任务" ? allTasks : panel === "日程" ? allSchedules : []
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
      ? allSchedules
          .filter((r) => r.status === "deleted")
          .sort((a, b) => b.removedOrder - a.removedOrder)
      : allDays
        ? allSchedules
            .filter((r) => r.status !== "deleted")
            .map(
              (r) =>
                ({
                  ...r,
                  until: r.until ? r.at + r.until - r.start : undefined,
                  outcome: allOccurrences.find(
                    (o) => o.at === r.at && o.scheduleId === r.id,
                  )?.outcome,
                }) as Item,
            )
        : entriesBetween(
            allSchedules,
            +from,
            +from.plus({ days: 1 }),
            allOccurrences,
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
  };
  const group: Record<string, Item[]> = {
    任务: allTasks,
    日程: allSchedules.slice().sort((left, right) => left.at - right.at),
    文件: allFiles,
    已归档: data.conversations.filter((row) => row.archived),
  };
  const split = !!submit[panel] && !calendar;
  const rows = (calendar ? schedules : group[panel] || [])
    .filter((row) => panel !== "文件" || row.conversationId === chat.id)
    .filter(
      (row) =>
        !["任务", "日程"].includes(panel) ||
        (calendar && deleted) ||
        done === ended(row),
    );
  const title = (id: string) =>
    data.conversations.find((row) => row.id === id)?.title || "对话已删除";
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
