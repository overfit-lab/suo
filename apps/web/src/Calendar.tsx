import { DateTime } from "luxon";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import type { Item } from "./api";

export function Calendar({
  selected,
  select,
  schedules,
}: {
  selected: DateTime;
  select: (day: DateTime) => void;
  schedules: Item[];
}) {
  const today = DateTime.now().setZone(selected.zoneName!);
  const month = selected.startOf("month");
  const start = month.startOf("week");
  const weeks = Math.ceil((month.weekday - 1 + month.daysInMonth!) / 7);
  const days = new Map<string, string[]>();
  for (const row of schedules) {
    if (row.status === "cancelled") continue;
    const at = DateTime.fromMillis(row.at, { zone: selected.zoneName! });
    const key = at.toISODate()!;
    const entries = days.get(key) || [];
    entries.push(`${at.toFormat("HH:mm")} ${row.title}`);
    days.set(key, entries);
  }
  return (
    <div className="calendar">
      <div className="calendar-nav">
        <h2 aria-live="polite">{month.toFormat("yyyy 年 M 月")}</h2>
        <Button variant="outline" size="sm" onClick={() => select(today)}>
          今天
        </Button>
        <IconButton
          label="上个月"
          onClick={() => select(selected.minus({ months: 1 }))}
        >
          <ChevronLeft />
        </IconButton>
        <IconButton
          label="下个月"
          onClick={() => select(selected.plus({ months: 1 }))}
        >
          <ChevronRight />
        </IconButton>
      </div>
      <div
        className="month"
        style={{ "--weeks": weeks } as React.CSSProperties}
      >
        {[..."一二三四五六日"].map((day) => (
          <small key={day}>周{day}</small>
        ))}
        {Array.from({ length: weeks * 7 }, (_, index) => {
          const day = start.plus({ days: index });
          const entries = days.get(day.toISODate()!) || [];
          return (
            <Button
              variant="plain"
              size="plain"
              key={index}
              className={day.month !== month.month ? "outside" : ""}
              aria-pressed={day.hasSame(selected, "day")}
              aria-current={day.hasSame(today, "day") ? "date" : undefined}
              aria-label={`${day.toFormat("yyyy年M月d日")}，${entries.length} 项日程`}
              onClick={() => select(day)}
            >
              <span>{day.day}</span>
              {entries.slice(0, 2).map((entry, index) => (
                <em className="truncate" key={index}>
                  {entry}
                </em>
              ))}
              {entries.length > 2 && (
                <small>另有 {entries.length - 2} 项</small>
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
