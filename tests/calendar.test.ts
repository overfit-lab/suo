import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { entriesBetween, occurrences } from "../packages/contracts/calendar.ts";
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
    until: "2030-03-09T10:30",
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
  assert.equal(entries[0].outcome, "one");
  assert.equal(entries.at(-1)?.outcome, "two");
  assert.equal(entries[1].outcome, undefined);
  assert.equal(entries[2].until - entries[2].at, 90 * 60000);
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

test("a morning brief is delivered once and the timeline keeps sleep and active runs", async (t) => {
  const { core } = fixture(t);
  const { s } = core;
  s.patch("preferences", { values: { ...s.prefs(), timezone: zone } });
  const now = at("2030-03-08T08:15");
  heartbeat(s, now - 3600000);
  heartbeat(s, now);
  core.schedule("main", "morning walk", now + 3600000, "daily", zone);
  s.put("run", { chat: "main", status: "running" });
  s.put("usage", { cost: 0.0123 });
  s.put("check", { status: "completed", outcome: "tests pass" });
  s.put("approval", {
    status: "pending",
    title: "publish",
    expires: now + 300000,
  });
  s.put("learningReport", { status: "completed", summary: "新建 2 个技能" });
  await core.poll(now);
  await core.poll(now + 60000);
  const view = core.snapshot();
  assert.match(view.morning?.body, /morning walk/);
  for (const entry of ["1 次检查", "新建 2 个技能", "$0.0123", "publish"])
    assert.ok(view.morning?.body.includes(entry), entry);
  assert.ok(view.timeline.some((row) => row.outcome === "tests pass"));
  assert.equal(s.all("inbox").filter((r) => r.title === "早晨摘要").length, 1);
  assert.ok(view.timeline.some((r) => r.kind === "sleep" && r.until === now));
  assert.ok(view.timeline.some((r) => r.kind === "run" && !r.until));
});
