import { DateTime } from "luxon";
import { useState } from "react";
import { action, type Item } from "../api/api";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { Textarea } from "../components/ui/textarea";
import { askValue } from "../components/Decision";

export function EntryControls({ row }: { row: Item }) {
  const [scheduledTask, setScheduledTask] = useState(
    row.scheduleKind === "task",
  );
  const [editing, edit] = useState(false);
  const format = (at: number) =>
    DateTime.fromMillis(at, { zone: row.zone }).toFormat("yyyy-MM-dd'T'HH:mm");
  const args = { id: row.id, expectedRevision: row.revision };
  if (row.status === "deleted")
    return (
      <Button
        variant="outline"
        size="sm"
        onClick={() => action(row.conversationId, "schedule.restore", args)}
      >
        恢复日程
      </Button>
    );
  return (
    <div
      data-suo-slot="schedule-actions"
      className="flex w-full flex-wrap gap-2"
    >
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setScheduledTask(row.scheduleKind === "task");
          edit(!editing);
        }}
      >
        {editing ? "收起编辑" : "编辑日程"}
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={async () => {
          const outcome = await askValue("本次结果", row.outcome ?? "", {
            accept: "保存",
          });
          if (outcome?.trim())
            await action(row.conversationId, "schedule.outcome", {
              ...args,
              at: row.at,
              outcome,
            });
        }}
      >
        记录结果
      </Button>
      <Button
        size="sm"
        variant="ghost"
        data-agent-confirm="删除这项日程及其重复提醒"
        onClick={() => action(row.conversationId, "schedule.delete", args)}
      >
        删除日程
      </Button>
      {editing && (
        <form
          className="grid w-full gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            if (fields.at === format(row.start)) delete fields.at;
            await action(row.conversationId, "schedule.update", {
              ...args,
              ...fields,
            });
            edit(false);
          }}
        >
          <Label>
            日程名称
            <Input name="title" defaultValue={row.title} required />
          </Label>
          <Label>
            开始时间 · {row.zone}
            <Input
              name="at"
              type="datetime-local"
              defaultValue={format(row.start)}
              required
            />
          </Label>
          <Label>
            结束时间
            <Input
              name="until"
              type="datetime-local"
              defaultValue={row.until ? format(row.until) : ""}
            />
          </Label>
          <Label>
            日程类型
            <NativeSelect
              name="scheduleKind"
              onChange={(event) =>
                setScheduledTask(event.target.value === "task")
              }
              defaultValue={row.scheduleKind || "reminder"}
            >
              <NativeSelectOption value="reminder">仅提醒</NativeSelectOption>
              <NativeSelectOption value="task">拉起助手执行</NativeSelectOption>
            </NativeSelect>
          </Label>
          {scheduledTask && (
            <Label>
              目标对话
              <NativeSelect
                name="target"
                defaultValue={row.target ?? "current"}
              >
                <NativeSelectOption value="current">
                  在当前对话执行
                </NativeSelectOption>
                <NativeSelectOption value="new">
                  每次新建对话
                </NativeSelectOption>
              </NativeSelect>
            </Label>
          )}
          <Label>
            备注
            <Textarea name="note" defaultValue={row.note} />
          </Label>
          <Button type="submit" size="sm">
            保存日程
          </Button>
        </form>
      )}
    </div>
  );
}
