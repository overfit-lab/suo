import { CalendarWeek } from "./CalendarWeek";
import { entriesBetween } from "../../../packages/contracts/calendar";
import type { Snapshot } from "./api";
import { useState } from "react";
import { DateTime } from "luxon";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  Calendar as Month,
  CalendarGrid,
  CalendarHeading,
  CalendarPrevious,
  CalendarNext,
  CalendarWeekdays,
  CalendarWeekday,
  CalendarWeeks,
  CalendarDay,
} from "@ui-sdk/react/calendar";
import { Button } from "./components/ui/button";
import type { Item } from "./api";
import "./calendar.css";

export function Calendar({
  selected,
  select,
  data,
}: {
  selected: DateTime;
  select: (day: DateTime) => void;
  data: Snapshot;
}) {
  const [week, showWeek] = useState(false);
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
  for (const row of entriesBetween(
    data.schedules,
    +month.minus({ days: 7 }),
    +month.plus({ months: 1, days: 7 }),
  )) {
    const key = DateTime.fromMillis(row.at, { zone }).toISODate()!;
    const entries = days.get(key) ?? [];
    entries.push(row);
    days.set(key, entries);
  }
  return (
    <div className="calendar" data-suo-slot="calendar">
      <div className="calendar-nav">
        <Button
          size="sm"
          variant={week ? "ghost" : "outline"}
          aria-pressed={!week}
          onClick={() => showWeek(false)}
        >
          月视图
        </Button>
        <Button
          size="sm"
          variant={week ? "outline" : "ghost"}
          aria-pressed={week}
          onClick={() => showWeek(true)}
        >
          周视图
        </Button>
      </div>
      {data.morning?.day === today.toISODate() && (
        <details data-suo-slot="brief">
          <summary>早晨摘要</summary>
          <p>{data.morning.body}</p>
        </details>
      )}
      {week ? (
        <CalendarWeek selected={selected} select={choose} data={data} />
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
          onMonthChange={(month, details) => {
            if (details.reason === "list-navigation") return preview(month);
            if (details.reason === "item-press") return;
            const first = DateTime.fromISO(month, { zone });
            choose(
              first.set({ day: Math.min(first.daysInMonth!, selected.day) }),
            );
          }}
        >
          <div className="calendar-nav">
            <CalendarHeading />
            <Button variant="outline" size="sm" onClick={() => choose(today)}>
              今天
            </Button>
            <CalendarPrevious aria-label="上个月">
              <ChevronLeft aria-hidden="true" />
            </CalendarPrevious>
            <CalendarNext aria-label="下个月">
              <ChevronRight aria-hidden="true" />
            </CalendarNext>
          </div>
          <CalendarGrid className="month">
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
