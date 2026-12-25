import { entriesBetween } from "../../../../packages/contracts/calendar";
import { useState } from "react";
import { DateTime } from "luxon";

import { parseBackend } from "../../../../packages/contracts/models.ts";
import { ended, timestamp, type Item } from "../api/api";
import { viewTitle } from "../api/destinations";
import { useCalendar, useLibrary, useWork } from "../api/queries";
import type { Workspace } from "../main";
export function usePanel(work: Workspace) {
  const { chat, data, go, panel, edit, show } = work;
  const workData = useWork(panel === "tasks").data;
  const calendarData = useCalendar(panel === "calendar").data;
  const libraryData = useLibrary(panel === "files" || panel === "tasks").data;
  const allTasks = workData?.tasks ?? [];
  const allSchedules = calendarData?.schedules ?? [];
  const allOccurrences = calendarData?.occurrences ?? [];
  const allFiles = libraryData?.files ?? [];
  const [value, set] = useState("");
  const selected = (
    panel === "tasks" ? allTasks : panel === "calendar" ? allSchedules : []
  ).find((r) => r.id === work.item);
  const [done, archive] = useState(() => (selected ? ended(selected) : false));
  const zone = data.preferences.timezone;
  const [date, selectDate] = useState<DateTime>(() =>
    panel === "calendar" && selected
      ? DateTime.fromMillis(selected.at, { zone })
      : DateTime.now().setZone(zone),
  );
  const [allDays, setAllDays] = useState(false);
  const calendar = panel === "calendar";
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
    tasks: "task.add",
    calendar: "remind",
  };
  const group: Record<string, Item[]> = {
    tasks: allTasks,
    calendar: allSchedules
      .slice()
      .sort((left, right) => left.at - right.at),
    files: allFiles,
    archive: data.conversations.filter((row) => row.archived),
  };
  const split = !!submit[panel] && !calendar;
  const rows = (calendar ? schedules : group[panel] || [])
    .filter((row) => panel !== "files" || row.conversationId === chat.id)
    .filter(
      (row) =>
        !["tasks", "calendar"].includes(panel) ||
        (calendar && deleted) ||
        done === ended(row),
    );
  const chatTitle = (id: string) =>
    data.conversations.find((row) => row.id === id)?.title || "对话已删除";
  const time = (ms: number) => timestamp(ms, data.preferences.timezone);
  const { preferences } = data;
  const agent = chat.backend || preferences["agent.default"];
  const parsedAgent = parseBackend(agent);
  const workers =
    parsedAgent.transport === "pi" &&
    parsedAgent.provider &&
    data.keys.includes(parsedAgent.provider)
      ? [agent, ...data.workerBackends]
      : data.workerBackends;
  return {
    work,
    chat,
    data,
    go,
    panel,
    title: viewTitle(panel),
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
    chatTitle,
    time,
    preferences,
    agent,
    workers,
  };
}
export type PanelState = ReturnType<typeof usePanel>;
