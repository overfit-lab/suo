import { useState, useDeferredValue } from "react";
import { DateTime } from "luxon";
import { useQuery } from "@tanstack/react-query";
import { ended, api, timestamp, type Item, type Message } from "./api";
import type { Workspace } from "./main";
export function usePanel(work: Workspace) {
  const { chat, data, go, panel, edit, show } = work;
  const [value, set] = useState(""),
    search = useDeferredValue(value.trim());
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
  const matchingChats =
    panel === "搜索"
      ? data.chats.filter((row) =>
          row.title.toLowerCase().includes(search.toLowerCase()),
        )
      : [];
  const {
    data: hits,
    isFetching,
    isError,
  } = useQuery({
    queryKey: ["search", search, data.cursor],
    queryFn: () => api<Message[]>("search?q=" + encodeURIComponent(search)),
    enabled: !!search && panel === "搜索",
  });
  const submit: Record<string, string> = {
    任务: "task.add",
    日程: "remind",
    记忆: "memory.add",
    话题: "topic.new",
    项目: "project.add",
  };
  const group: Record<string, Item[]> = {
    任务: data.tasks,
    日程: data.schedules.slice().sort((left, right) => left.at - right.at),
    文件: data.files,
    项目: data.projects,
    已归档: data.chats.filter((row) => row.archived),
    话题: data.topics,
  };
  const split = !!submit[panel] && !calendar;
  const rows = (group[panel] || [])
    .filter(
      (row) =>
        !calendar ||
        allDays ||
        DateTime.fromMillis(row.at, { zone }).hasSame(date, "day"),
    )
    .filter((row) => !["话题", "文件"].includes(panel) || row.chat === chat.id)
    .filter((row) => !["任务", "日程"].includes(panel) || done === ended(row));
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
    search,
    done,
    archive,
    zone,
    date,
    selectDate,
    allDays,
    setAllDays,
    calendar,
    matchingChats,
    hits,
    isFetching,
    isError,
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
