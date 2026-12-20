import { DateTime } from "luxon";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { entriesBetween } from "../../../packages/contracts/calendar";
import { Button } from "./components/ui/button";
import type { Snapshot } from "./api";
import { stateLabels } from "../../../packages/contracts/labels";

export function CalendarWeek({
  selected,
  select,
  data,
}: {
  selected: DateTime;
  select: (day: DateTime) => void;
  data: Snapshot;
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
    <div data-suo-slot="week" className="calendar-week">
      <div className="calendar-nav">
        <h2>
          {start.toFormat("M月d日")} –{" "}
          {end.minus({ days: 1 }).toFormat("M月d日")}
        </h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => select(DateTime.now().setZone(zone))}
        >
          今天
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="上一周"
          onClick={() => select(selected.minus({ weeks: 1 }))}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="下一周"
          onClick={() => select(selected.plus({ weeks: 1 }))}
        >
          <ChevronRight />
        </Button>
      </div>
      {Array.from({ length: 7 }, (_, index) => {
        const day = start.plus({ days: index });
        const next = day.plus({ days: 1 });
        const rows = [...entries, ...data.timeline]
          .filter(
            (r) =>
              r.at < +next &&
              (r.at >= +day ||
                (r.until ?? (r.status === "running" ? Date.now() : r.at)) >
                  +day),
          )
          .sort((a, b) => a.at - b.at);
        return (
          <div
            key={index}
            data-suo-slot="week-day"
            data-selected={day.hasSame(selected, "day")}
          >
            <Button size="sm" variant="ghost" onClick={() => select(day)}>
              {day.setLocale("zh-CN").toFormat("ccc d")}
            </Button>
            <div>
              {!rows.length && <small>空闲</small>}
              {rows.map((r) => (
                <div
                  key={`${r.id}-${r.at}`}
                  data-suo-slot="week-entry"
                  data-kind={r.kind}
                >
                  <time>
                    {local(Math.max(+day, r.at))}
                    {r.until &&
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
