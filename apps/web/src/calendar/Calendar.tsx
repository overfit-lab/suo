import { CalendarWeek } from "./CalendarWeek";
import { entriesBetween } from "../../../../packages/contracts/calendar";
import type { ShellSnapshot, Item } from "../api/api";
import { useCalendar } from "../api/queries";
import { useState } from "react";
import { DateTime } from "luxon";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  Calendar as Month,
  CalendarGrid,
  CalendarWeekdays,
  CalendarWeekday,
  CalendarWeeks,
  CalendarDay,
} from "@ui-sdk/react/calendar";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Button } from "../components/ui/button";
import "./calendar.css";

export function Calendar({
  selected,
  select,
  data,
}: {
  selected: DateTime;
  select: (day: DateTime) => void;
  data: ShellSnapshot;
}) {
  const [view, setView] = useState<"month" | "week">("month");
  const [previewMonth, preview] = useState<string>();
  function choose(day: DateTime) {
    preview(undefined);
    select(day);
  }
  const zone = selected.zoneName!;
  const today = DateTime.now().setZone(zone);
  const days = new Map<string, Item[]>();
  const month = DateTime.fromISO(previewMonth ?? selected.toFormat("yyyy-MM"), {
    zone,
  }).startOf("month");
  const calendar = useCalendar();
  const schedules = calendar.data?.schedules ?? [];
  const occurrences = calendar.data?.occurrences ?? [];
  const timeline = calendar.data?.timeline ?? [];
  for (const row of entriesBetween(
    schedules,
    +month.minus({ days: 7 }),
    +month.plus({ months: 1, days: 7 }),
  )) {
    const key = DateTime.fromMillis(row.at, { zone }).toISODate()!;
    const entries = days.get(key) ?? [];
    entries.push(row);
    days.set(key, entries);
  }

  const weekStart = selected.startOf("week");
  const weekEnd = weekStart.plus({ weeks: 1 });
  const heading =
    view === "week"
      ? `${weekStart.toFormat("M月d日")} – ${weekEnd.minus({ days: 1 }).toFormat("M月d日")}`
      : month.toFormat("yyyy年M月");

  function step(delta: -1 | 1) {
    if (view === "week") {
      choose(selected.plus({ weeks: delta }));
      return;
    }
    const nextMonth = month.plus({ months: delta });
    choose(
      nextMonth.set({
        day: Math.min(nextMonth.daysInMonth!, selected.day),
      }),
    );
  }

  return (
    <div className="calendar" data-suo-slot="calendar">
      <div className="calendar-header">
        <h2>{heading}</h2>
        <div className="calendar-controls">
          <div className="calendar-stepper" role="group" aria-label="切换日期范围">
            <Button
              variant="ghost"
              size="icon"
              aria-label={view === "week" ? "上一周" : "上个月"}
              onClick={() => step(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="calendar-today"
              onClick={() => choose(today)}
            >
              今天
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={view === "week" ? "下一周" : "下个月"}
              onClick={() => step(1)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
          <SegmentedControl
            className="calendar-view-switch"
            aria-label="日程视图"
            value={view}
            onValueChange={(next) => {
              if (next === "month" || next === "week") setView(next);
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="month">月视图</SegmentedControlItem>
            <SegmentedControlItem value="week">周视图</SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>
      {view === "week" ? (
        <CalendarWeek
          selected={selected}
          today={today}
          select={choose}
          data={{ schedules, occurrences, timeline }}
        />
      ) : (
        <Month
          locale="zh-CN"
          weekStartsOn={1}
          today={today.toISODate()!}
          value={selected.toISODate()!}
          month={previewMonth ?? selected.toFormat("yyyy-MM")}
          onValueChange={(day) => {
            if (typeof day === "string")
              choose(DateTime.fromISO(day, { zone }));
          }}
          onMonthChange={(next, details) => {
            if (details.reason === "list-navigation") return preview(next);
            if (details.reason === "item-press") return;
            const first = DateTime.fromISO(next, { zone });
            choose(
              first.set({ day: Math.min(first.daysInMonth!, selected.day) }),
            );
          }}
        >
          <CalendarGrid className="month" aria-label={heading}>
            <CalendarWeekdays>
              {(index) => <CalendarWeekday index={index} />}
            </CalendarWeekdays>
            <CalendarWeeks>
              {(cell) => {
                const entries = days.get(cell.date) ?? [];
                const day = DateTime.fromISO(cell.date, { zone });
                return (
                  <CalendarDay
                    value={cell.date}
                    aria-label={`${day.toFormat("yyyy年M月d日")}，${entries.length} 项日程`}
                  >
                    <div className="date-cell">
                      <span>{day.day}</span>
                      {entries.slice(0, 2).map((row) => (
                        <em className="truncate" key={row.id}>
                          {DateTime.fromMillis(row.at, { zone }).toFormat(
                            "HH:mm",
                          )}{" "}
                          {row.title}
                        </em>
                      ))}
                      {entries.length > 2 && (
                        <small>另有 {entries.length - 2} 项</small>
                      )}
                    </div>
                  </CalendarDay>
                );
              }}
            </CalendarWeeks>
          </CalendarGrid>
        </Month>
      )}
    </div>
  );
}
