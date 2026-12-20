import { DateTime } from "luxon";
import type { Store } from "../storage/index.ts";
import { entriesBetween } from "../contracts/calendar.ts";

export function timeline(s: Store) {
  return s.db
    .prepare(
      `SELECT r.id,r.kind,r.chat,
    coalesce(nullif(r.payload->>'title',''),t.payload->>'title','运行') AS title,
    substr(r.payload->>'outcome',1,240) AS outcome,
    r.payload->>'status' AS status,coalesce(r.payload->>'at',r.payload->>'created') AS start,
    coalesce(r.payload->>'until',r.updated) AS finish
    FROM items r LEFT JOIN items t ON t.id=coalesce(r.payload->>'taskId',r.chat)
    WHERE r.kind IN ('run','attempt','sleep','check') AND (r.kind!='run' OR r.payload->>'taskId' IS NULL)
    ORDER BY r.updated DESC LIMIT 1500`,
    )
    .all()
    .map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      chat: String(row.chat),
      status: String(row.status),
      outcome: row.outcome ? String(row.outcome) : undefined,
      title: String(row.title),
      at: Number(row.start),
      until: row.status === "running" ? undefined : Number(row.finish),
    }));
}
function activitySince(s: Store, since: number, now: number) {
  const activity = s.db
    .prepare(
      `SELECT kind, payload->>'status' AS status,
    payload->>'cost' AS cost, payload->>'summary' AS summary, payload->>'title' AS title
    FROM items WHERE kind IN ('run','task','check','learningReport','usage')
    AND updated>=? AND updated<? AND (kind!='run' OR payload->>'taskId' IS NULL)
    ORDER BY updated DESC`,
    )
    .all(since, now);
  const completed = activity.filter((row) => row.status === "completed");
  const count = (kind: string) =>
    completed.filter((row) => row.kind === kind).length;
  const reports = completed.filter(
    (row) => row.kind === "learningReport" && row.summary,
  );
  const usage = activity.filter((row) => row.kind === "usage");
  const cost = usage.reduce((sum, row) => sum + Number(row.cost ?? 0), 0);
  const waiting = s.byStatus("approval", "pending");
  return [
    completed.length &&
      `完成了 ${count("run")} 次回复、${count("task")} 个任务、${count("check")} 次检查`,
    ...reports.slice(0, 5).map((row) => `学习记录 · ${row.summary}`),
    usage.length && `已报告费用 · $${cost.toFixed(4)}`,
    waiting.length &&
      `待审批 ${waiting.length} 项 · ${waiting
        .slice(0, 5)
        .map((row) => row.title)
        .join("、")}`,
  ].filter(Boolean);
}
export function briefFacts(s: Store, now: number) {
  const prefs = s.prefs();
  const date = DateTime.fromMillis(now, { zone: prefs.timezone });

  const day = date.toISODate();
  const start = date.startOf("day");
  const previous = s.get("morning");
  const since = previous?.summarized ?? s.need("preferences").created;
  // The first brief covers the stretch from setup until the next morning.
  return {
    day,
    since,
    start,
    pending: previous?.day !== day && since < +start,
  };
}
export function morning(s: Store, now: number) {
  const prefs = s.prefs();
  const { day, since, start, pending } = briefFacts(s, now);
  if (!pending) return;
  const history = s.all("occurrence");
  const entries = entriesBetween(
    s.all("schedule"),
    +start,
    +start.plus({ days: 1 }),
    history,
  );
  const results = history.filter(
    (o) =>
      o.completedAt >= since &&
      o.completedAt < now &&
      s.get(o.scheduleId)?.status !== "deleted",
  );
  const lines = [
    ...activitySince(s, since, now),
    ...results.map((r) => `${r.title} · ${r.outcome}`),
    ...entries.map(
      (r) =>
        `${DateTime.fromMillis(r.at, { zone: prefs.timezone }).toFormat("HH:mm")} ${r.title}${r.note ? " · " + r.note : ""}`,
    ),
  ];
  const body = lines.join("\n") || "今天暂无日程";
  s.tx(() => {
    s.put("brief", { day, body, summarized: now }, "morning");
    if (lines.length) s.inbox("main", "早晨摘要", body, { day });
  });
}
export function heartbeat(s: Store, now: number) {
  const last = Number(
    s.db.prepare("SELECT value FROM clock WHERE id=1").get()?.value,
  );
  if (last && now - last < 30000) return;
  if (last && now - last > 90000)
    s.put("sleep", { at: last, until: now, title: "休眠", status: "done" });
  s.db.prepare("INSERT OR REPLACE INTO clock VALUES(1,?)").run(now);
}
