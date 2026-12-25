import { DateTime } from "luxon";
import { entriesBetween } from "../../../../packages/contracts/calendar";
import { Button } from "../components/ui/button";
import type { CalendarSnapshot } from "../api/api";
import { stateLabels } from "../../../../packages/contracts/labels";

export function CalendarWeek({
  selected,
  today,
  select,
  data,
}: {
  selected: DateTime;
  today: DateTime;
  select: (day: DateTime) => void;
  data: CalendarSnapshot;
}) {
  const start = selected.startOf("week");
  const zone = selected.zoneName!;
  const end = start.plus({ weeks: 1 });
  const entries = entriesBetween(
    data.schedules,
    +start,
    +end,
    data.occurrences,
  );
  const local = (at: number) =>
    DateTime.fromMillis(at, { zone }).toFormat("HH:mm");
  return (
    <div data-suo-slot="week" className="week-list">
      {Array.from({ length: 7 }, (_, index) => {
        const day = start.plus({ days: index });
        const next = day.plus({ days: 1 });
        const isToday = day.hasSame(today, "day");
        const rows = [...entries, ...data.timeline]
          .filter(
            (r) =>
              r.at < +next &&
              (r.at >= +day ||
                (r.kind !== "schedule" &&
                  (r.until ?? (r.status === "running" ? Date.now() : r.at)) >
                    +day)),
          )
          .sort((a, b) => a.at - b.at);
        return (
          <div
            key={day.toISODate()}
            data-suo-slot="week-day"
            data-selected={day.hasSame(selected, "day") || undefined}
            data-today={isToday || undefined}
          >
            <Button
              size="sm"
              variant="ghost"
              className="week-day-label"
              onClick={() => select(day)}
            >
              <span className="week-day-weekday">
                {day.setLocale("zh-CN").toFormat("ccc")}
              </span>
              <span className="week-day-num">{day.day}</span>
            </Button>
            <div className="week-day-entries">
              {!rows.length && <small>空闲</small>}
              {rows.map((r) => (
                <div
                  key={`${r.id}-${r.at}`}
                  data-suo-slot="week-entry"
                  data-kind={r.kind}
                >
                  <time>
                    {local(Math.max(+day, r.at))}
                    {r.kind !== "schedule" &&
                      r.until &&
                      ` – ${r.until >= +next ? "24:00" : local(r.until)}`}
                  </time>
                  <span>
                    {r.title}
                    {r.kind === "schedule"
                      ? r.outcome
                        ? ` · ${r.outcome}`
                        : ""
                      : r.kind === "sleep"
                        ? ""
                        : ` · ${stateLabels[r.status] || "已结束"}${r.outcome ? " · " + r.outcome : ""}`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
