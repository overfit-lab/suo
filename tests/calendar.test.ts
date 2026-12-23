import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { action } from "../packages/core/commands.ts";
import { registry } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";
import {
  entriesBetween,
  latestOccurrence,
  nextOccurrence,
  occurrences,
} from "../packages/contracts/calendar.ts";
import { heartbeat } from "../packages/scheduler/timeline.ts";
import { fixture } from "./fixture.ts";

const zone = "America/New_York";
const at = (date: string) => DateTime.fromISO(date, { zone }).toMillis();
test("daily local reminders return to the anchor after a DST gap and choose the first autumn occurrence", (t) => {
  const { core } = fixture(t);
  const spring = core.schedule(
    "main",
    "spring",
    "2030-03-09T02:30",
    "daily",
    zone,
  );
  const times = [...occurrences(spring, spring.start, at("2030-03-12"))];
  assert.deepEqual(
    times.map((t) => DateTime.fromMillis(t, { zone }).toFormat("HH:mm")),
    ["02:30", "03:30", "02:30"],
  );
  const fall = core.schedule("main", "fall", "2030-11-02T01:30", "daily", zone);
  const autumn = [...occurrences(fall, fall.start, at("2030-11-05"))];
  assert.equal(autumn.length, 3);
  assert.equal(autumn[1], Date.parse("2030-11-03T01:30:00-04:00"));
});

test("after downtime only the latest missed occurrence fires, delivery and separate outcomes survive restart", async (t) => {
  const { core, restart } = fixture(t);
  const row = await action(core, "main", "remind", {
    title: "brief",
    at: "2030-03-09T09:00",
    until: "2030-03-20T10:30",
    zone,
    repeat: "daily",
    note: "bring notes",
  });
  const next = await restart();
  const now = at("2030-03-13T13:05");
  await next.poll(now);
  await next.poll(now + 1000);
  const latest = next.s.need(row.id);
  assert.equal(latest.doneThrough, at("2030-03-13T09:00"));
  assert.equal(latest.at, at("2030-03-14T09:00"));
  assert.equal(next.s.all("occurrence").length, 1);
  assert.equal(next.s.all("occurrence")[0].at, latest.doneThrough);
  for (const [time, outcome] of [
    [row.start, "one"],
    [latest.doneThrough, "two"],
  ])
    await action(next, "main", "schedule.outcome", {
      id: row.id,
      at: time,
      outcome,
    });
  const entries = entriesBetween(
    [latest],
    row.start,
    now,
    next.s.all("occurrence"),
  );
  assert.equal(entries.length, 5);
  assert.equal(entries[0].outcome, "one");
  assert.equal(entries.at(-1)?.outcome, "two");
  assert.equal(entries[1].outcome, undefined);
  assert.equal(entries[2].until, undefined);
  assert.ok(entries.every((entry) => entry.at < at("2030-03-20T10:30")));
  const detail = await registry(
    next,
    "main",
    uid(),
    t.signal,
  ).schedule_get.call({ id: row.id });
  assert.deepEqual(
    detail.occurrences.map((o: any) => o.outcome),
    ["two", "one"],
  );
  await assert.rejects(
    action(next, "main", "schedule.outcome", {
      id: row.id,
      at: now,
      outcome: "bad",
    }),
  );
  await next.poll(latest.at);
  assert.equal(next.s.byStatus("occurrence", "delivered").length, 2);
});

test("calendar ownership is derived from the caller and deletion keeps the latest fifty entries", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), t.signal);
  const owner = await action(core, "main", "remind", {
    title: "mine",
    at: Date.now() + 100000,
    by: "agent",
  });
  assert.equal(owner.by, "owner");
  await assert.rejects(tools.schedule_cancel.call({ id: owner.id }), {
    statusCode: 403,
  });
  await assert.rejects(
    tools.schedule_update.call({ id: owner.id, title: "changed" }),
    { statusCode: 403 },
  );
  const own = await tools.schedule_create.call({
    title: "assistant",
    when: "2031-03-04T09:00",
    note: "hi",
  });
  assert.equal(own.by, "agent");
  await tools.schedule_update.call({ id: own.id, note: "changed" });
  await tools.schedule_cancel.call({ id: own.id });
  assert.equal(
    (await action(core, "main", "schedule.restore", { id: own.id })).note,
    "changed",
  );
  await action(core, "main", "schedule.delete", { id: owner.id });
  for (let i = 0; i < 50; i++)
    await action(core, "main", "schedule.delete", {
      id: core.schedule("main", "x", Date.now() + 100000).id,
    });
  assert.equal(core.s.get(owner.id), undefined);
  assert.equal(core.s.byStatus("schedule", "deleted").length, 50);
});

test("timeline keeps sleep intervals, completed checks, and active runs", async (t) => {
  const { core } = fixture(t);
  const { s } = core;
  s.patch("preferences", { values: { ...s.prefs(), timezone: zone } });
  const now = at("2030-03-08T08:15");
  heartbeat(s, now - 3600000);
  heartbeat(s, now);
  s.put("run", { chat: "main", status: "running" });
  s.put("check", { status: "completed", outcome: "tests pass" });
  await core.poll(now);
  const view = core.snapshot();
  assert.ok(view.timeline.some((row) => row.outcome === "tests pass"));
  assert.ok(view.timeline.some((r) => r.kind === "sleep" && r.until === now));
  assert.ok(view.timeline.some((r) => r.kind === "run" && !r.until));
});

test("scheduleKind routes reminder to inbox/chat and task to agent through the behavior tree", async (t) => {
  const { core } = fixture(t);
  const { s } = core;
  const due = Date.now() + 5000;
  await action(core, "main", "remind", {
    title: "喝水",
    at: due,
    repeat: "once",
    scheduleKind: "reminder",
  });
  await action(core, "main", "remind", {
    title: "订外卖",
    at: due,
    repeat: "once",
    scheduleKind: "task",
  });
  await core.poll(due + 1000);

  const inbox = s.all("inbox", "main");
  assert.ok(inbox.some((row) => row.title === "喝水"));
  assert.ok(!inbox.some((row) => row.title === "订外卖"));

  const messages = s.messages("main");
  assert.ok(
    messages.some((m) => m.role === "system" && m.text.includes("Reminder · 喝水")),
  );
  assert.ok(
    messages.some(
      (m) => m.source === "automation" && m.text.includes("订外卖"),
    ),
  );
});

test("until is the exclusive end boundary for recurring occurrences", () => {
  const start = Date.UTC(2030, 2, 9, 9, 0);
  const until = Date.UTC(2030, 2, 11, 9, 0);
  const row = {
    id: "scope",
    kind: "schedule",
    conversationId: "main",
    title: "scope",
    created: start,
    updated: start,
    revision: 1,
    start,
    until,
    repeat: "daily",
    zone: "UTC",
    status: "active",
  };
  assert.deepEqual(
    [...occurrences(row, start, start + 10 * 86400000)],
    [start, start + 86400000],
  );
  assert.equal(nextOccurrence(row, start + 86400000), undefined);
  assert.equal(latestOccurrence(row, until + 86400000), start + 86400000);
  const entries = entriesBetween([row], start, until);
  assert.deepEqual(
    entries.map((entry) => entry.at),
    [start, start + 86400000],
  );
  assert.ok(entries.every((entry) => entry.until === undefined));
});
