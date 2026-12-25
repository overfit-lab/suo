import assert from "node:assert/strict";
import test from "node:test";
import {
  conditionLines,
  defaultFieldValue,
  defaultOpForField,
  describeGuard,
  fieldOptions,
  fields,
  triggerTitle,
} from "../apps/web/src/tree/treeConditions.ts";
import { eventIds } from "../packages/contracts/behavior.ts";
import type { Draft } from "../apps/web/src/tree/treeDraft.ts";
import type { TreeItem } from "../apps/web/src/tree/treeModel.ts";
import { thresholds } from "../packages/contracts/learning.ts";
import { entries } from "../packages/behavior/root.ts";
import { seed } from "../packages/behavior/seed.ts";

const limits = thresholds.parse({ turns: 19, memories: 7, pressure: 83 });
test("a node with no extra guard still shows its event requirements", () => {
  const notice = Array.from(entries(seed())).find(
    (entry) => entry.type === "remind",
  )!;
  const lines = conditionLines(
    [
      {
        ...notice,
        title: "发送提醒",
        entry: notice,
        detail: notice.description,
        children: undefined,
      },
    ],
    limits,
    notice.when,
  );
  assert.ok(lines.some((line) => line.text === "事件包含提醒内容"));
  assert.equal(
    triggerTitle({ phase: "event", on: "message.received" }),
    "收到消息",
  );
  assert.equal(
    triggerTitle({ phase: "event", on: "clock.tick" }),
    "时钟心跳",
  );
});
test("nested alternatives retain their grouping and show the selected thresholds", () => {
  const consolidation = Array.from(entries(seed())).find(
    (entry) => entry.id === "memory_consolidation",
  )!;
  const text = describeGuard(consolidation.when!, limits);
  assert.equal(
    text,
    "压缩或归档前待抢救记忆 或 （会话静默时长（秒） 至少 300 且 （待整合轮数 至少 3 或 对话包含实质内容 或 变更的记忆条数 至少 7 或 （变更的记忆条数 至少 1 且 记忆用量 至少 83%）））",
  );
  assert.equal(
    describeGuard({ path: "hour", op: "gte", value: 6 }),
    "当地时间已到 06:00",
  );
});
test("a reminder inherits the branch trigger and the earlier condition in its sequence", () => {
  const draft: Draft = {
    title: "报销提示",
    spec: {
      phase: "event",
      on: "message.received",
      order: 0,
      parent: "root",
      root: {
        type: "sequence",
        when: { path: "quiet", op: "eq", value: false },
        children: [
          {
            type: "condition",
            path: "event.text",
            op: "contains",
            value: "发票",
          },
          { type: "remind" },
        ],
      },
    },
  };
  const reminder: TreeItem = {
    id: "r.1",
    type: "remind",
    title: "提醒",
    detail: "开票",
    path: [1],
  };
  const parent: TreeItem = {
    id: "r",
    type: "sequence",
    title: draft.title,
    detail: "",
    draft,
    path: [],
    children: [
      {
        id: "r.0",
        type: "condition",
        title: "条件判断",
        detail: "消息内容 包含 发票",
      },
      reminder,
    ],
  };
  const lines = conditionLines([reminder, parent], limits, undefined);
  assert.deepEqual(
    lines.map((line) => line.text),
    ["收到消息", "处于跟进时段", "消息内容 包含 发票"],
  );
});

test("schedule condition fields expose structured schedule and repeat choices with readable summaries", () => {
  assert.ok(!eventIds.includes("calendar.meeting_soon" as never));
  assert.equal(fields["event.scheduleId"], "日程");
  assert.equal(fields["event.repeat"], "日程重复频率");
  assert.equal(fields["event.note"], "日程备注");
  assert.equal(triggerTitle({ phase: "event", on: "schedule.due" }), "日程到期");

  const resources = {
    schedules: [
      { id: "sch_1", title: "每日早报", repeat: "daily", status: "active" },
      { id: "sch_2", title: "周报提醒", repeat: "weekly", status: "done" },
      { id: "sch_3", title: "已删日程", repeat: "once", status: "deleted" },
    ],
  };
  const choices = fieldOptions("event.scheduleId", resources);
  assert.deepEqual(choices, [
    { value: "sch_1", label: "每日早报 · 每天" },
    { value: "sch_2", label: "周报提醒 · 每周 · 已结束" },
  ]);
  assert.equal(defaultOpForField("event.scheduleId", "contains"), "eq");
  assert.equal(defaultFieldValue("event.scheduleId", resources), "sch_1");
  assert.equal(
    describeGuard(
      { path: "event.scheduleId", op: "eq", value: "sch_1" },
      limits,
      resources,
    ),
    "日程 等于 每日早报",
  );
  assert.equal(
    describeGuard(
      { path: "event.scheduleId", op: "in", value: ["sch_1", "sch_3"] },
      limits,
      resources,
    ),
    "日程 属于 每日早报、已删日程（已删除）",
  );
  assert.equal(
    describeGuard({ path: "event.repeat", op: "eq", value: "weekdays" }),
    "日程重复频率 等于 工作日",
  );
  assert.equal(
    describeGuard({ path: "event.kind", op: "eq", value: "schedule.due" }),
    "事件类型 等于 日程到期",
  );
});
