import type { Store } from "../storage/index.ts";

export function timeline(s: Store) {
  return s.db
    .prepare(
      `SELECT r.id,r.kind,r.conversation,
    coalesce(nullif(r.payload->>'title',''),t.payload->>'title','运行') AS title,
    substr(r.payload->>'outcome',1,240) AS outcome,
    r.payload->>'status' AS status,coalesce(r.payload->>'at',r.payload->>'created') AS start,
    coalesce(r.payload->>'until',r.updated) AS finish
    FROM items r LEFT JOIN items t ON t.id=coalesce(r.payload->>'taskId',r.conversation)
    WHERE r.kind IN ('run','attempt','sleep','check') AND (r.kind!='run' OR r.payload->>'taskId' IS NULL)
    ORDER BY r.updated DESC LIMIT 1500`,
    )
    .all()
    .map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      conversationId: String(row.conversation),
      status: String(row.status),
      outcome: row.outcome ? String(row.outcome) : undefined,
      title: String(row.title),
      at: Number(row.start),
      until: row.status === "running" ? undefined : Number(row.finish),
    }));
}

export function heartbeat(s: Store, now: number) {
  const last = Number(
    s.db.prepare("SELECT value FROM clock WHERE id=1").get()?.value,
  );
  if (last && now - last < 30000) return;
  if (last && now - last > 90000)
    s.put("sleep", { at: last, until: now, title: "Sleep", status: "done" });
  s.db.prepare("INSERT OR REPLACE INTO clock VALUES(1,?)").run(now);
}
