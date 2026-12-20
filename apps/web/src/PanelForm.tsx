import { defaultProjectId } from "../../../packages/contracts/project";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Label } from "./components/ui/label";
import { Checkbox } from "./components/ui/checkbox";
import { Input } from "./components/ui/input";
import { DateTime } from "luxon";
import { Button } from "./components/ui/button";
import { action, flash } from "./api";
import { labelOf } from "../../../packages/contracts/labels.ts";
import { workspaceLevels } from "../../../packages/contracts/workspace.ts";
import { type PanelState } from "./usePanel";
import { MemoryFields } from "./MemoryControls";
import { Textarea } from "./components/ui/textarea";
export function PanelForm({
  onSaved,
  chat,
  data,
  panel,
  value,
  set,
  archive,
  setDeleted,
  zone,
  date,
  selectDate,
  calendar,
  submit,
  split,
  preferences,
  agent,
  workers,
}: PanelState & { onSaved?: () => void }) {
  const [access, setAccess] = useState("none");
  const project = data.projects.find((row) => row.id === chat.projectId);
  const hasDirectory = !!project?.directory;
  const workspace =
    project?.id === defaultProjectId ? project.title : "项目目录";
  return (
    <form
      className="create-item"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const args = Object.fromEntries(fields);
        await action(chat.id, submit[panel], {
          ...args,
          ...(panel === "记忆" ? { key: args.key || undefined } : {}),
          files: fields.getAll("file"),
          auto: args.auto === "on",
          ...(panel === "任务"
            ? {
                delegated: args.useProject === "on",
                workspace: args.copyMode || "share",
                budget: Object.fromEntries(
                  ["calls", "cost", "seconds"]
                    .filter((k) => args[k])
                    .map((k) => [k, Number(args[k])]),
                ),
                access: {
                  web: args.web === "on",
                  workspace: args.workspace || "none",
                },
              }
            : {}),
        });
        set("");
        form.reset();
        setAccess("none");
        archive(false);
        setDeleted(false);
        if (calendar) selectDate(DateTime.fromISO(String(args.at), { zone }));
        flash("已保存");
        onSaved?.();
      }}
    >
      {split && !onSaved && <h2>添加{panel}</h2>}
      <small>
        当前聊天 · {chat.title}
        {panel === "日程" ? " · " + preferences.timezone : ""}
      </small>
      {panel === "记忆" ? (
        <Textarea
          autoFocus
          required
          name="title"
          aria-label="记忆内容"
          placeholder="添加记忆"
          value={value}
          onChange={(event) => set(event.target.value)}
          maxLength={4000}
        />
      ) : (
        <div className="row">
          <Input
            autoFocus={!!onSaved}
            required
            name="title"
            aria-label={panel + "名称"}
            placeholder={"添加" + panel}
            value={value}
            onChange={(event) => set(event.target.value)}
            maxLength={4000}
          />
          {!onSaved && <Button type="submit">添加</Button>}
        </div>
      )}
      {panel === "记忆" && <MemoryFields chat={chat} />}
      {panel === "日程" && (
        <>
          <div className="row">
            <Input
              type="datetime-local"
              required
              name="at"
              key={date.toISODate()}
              aria-label="提醒时间"
              defaultValue={(date.hasSame(DateTime.now().setZone(zone), "day")
                ? DateTime.now().setZone(zone).plus({ hours: 1 })
                : date.set({ hour: 9, minute: 0 })
              ).toFormat("yyyy-MM-dd'T'HH:mm")}
            />
            <NativeSelect aria-label="重复频率" name="repeat">
              <NativeSelectOption value="once">一次</NativeSelectOption>
              <NativeSelectOption value="daily">每天</NativeSelectOption>
              <NativeSelectOption value="weekdays">工作日</NativeSelectOption>
              <NativeSelectOption value="weekly">每周</NativeSelectOption>
            </NativeSelect>
          </div>
          <Collapsible>
            <CollapsibleTrigger>结束时间、备注和会议选项</CollapsibleTrigger>
            <CollapsibleContent keepMounted>
              <Label>
                结束时间
                <Input type="datetime-local" name="until" />
              </Label>
              <Label>
                备注
                <Textarea name="note" maxLength={8192} />
              </Label>
              <Label>
                <Checkbox name="meeting" />
                设为单次会议，提前十分钟检查冲突
              </Label>
              <Label>
                时长（分钟）
                <Input
                  type="number"
                  defaultValue="30"
                  name="duration"
                  min={1}
                  max={1440}
                />
              </Label>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
      {panel === "任务" && (
        <Collapsible>
          <CollapsibleTrigger>交给助手处理</CollapsibleTrigger>
          <CollapsibleContent keepMounted>
            <Label>
              <Checkbox disabled={!workers.length} name="auto" /> 添加后立即执行
            </Label>
            <div className="row">
              <NativeSelect
                defaultValue={workers.includes(agent) ? agent : workers[0]}
                name="backend"
                aria-label="执行助手"
              >
                {workers.map((id) => (
                  <NativeSelectOption key={id} value={id}>
                    {labelOf(id)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <NativeSelect aria-label="执行方式" name="relation">
                <NativeSelectOption value="worker">临时执行</NativeSelectOption>
                <NativeSelectOption value="sub">子聊天</NativeSelectOption>
                <NativeSelectOption value="new">独立聊天</NativeSelectOption>
              </NativeSelect>
            </div>
            {hasDirectory && (
              <Label>
                工作方式
                <NativeSelect
                  name="copyMode"
                  defaultValue={
                    project?.projectKind === "ssh" ? "share" : "new"
                  }
                  aria-label="工作方式"
                >
                  {project?.projectKind !== "ssh" && (
                    <NativeSelectOption value="new">
                      隔离副本
                    </NativeSelectOption>
                  )}
                  <NativeSelectOption value="share">
                    共享工作区
                  </NativeSelectOption>
                </NativeSelect>
              </Label>
            )}
            <Label>
              模型调用预算
              <Input
                name="calls"
                type="number"
                min={1}
                placeholder="次数，可选"
              />
            </Label>
            <div className="row">
              <Label>
                费用上限（美元）
                <Input
                  name="cost"
                  type="number"
                  step="any"
                  min={0.000001}
                  placeholder="可选"
                />
              </Label>
              <Label>
                时限（秒）
                <Input
                  name="seconds"
                  type="number"
                  min={1}
                  max={2147483}
                  placeholder="可选"
                />
              </Label>
            </div>
            <p>
              执行助手会收到任务内容和选中的附件。可以单独授权它使用以下能力。
            </p>
            <Label>
              <Checkbox name="web" />
              允许联网查阅资料
            </Label>
            {project?.connector && project.binding && (
              <Label>
                <Checkbox name="useProject" />
                使用当前项目 · {project.title}
              </Label>
            )}
            {hasDirectory && (
              <Label>
                {workspace}
                <NativeSelect
                  key={workspace}
                  name="workspace"
                  aria-label={`${workspace}权限`}
                  value={access}
                  onChange={(event) => setAccess(event.target.value)}
                >
                  {Object.entries(workspaceLevels).map(([level, label]) => (
                    <NativeSelectOption key={level} value={level}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Label>
            )}
            <p>外部助手自带的工具由其自身管理。</p>
            {data.files
              .filter((row) => row.chat === chat.id)
              .map((row) => (
                <Label key={row.id}>
                  <Checkbox name="file" value={row.id} />
                  {row.title}
                </Label>
              ))}
          </CollapsibleContent>
        </Collapsible>
      )}
      {onSaved && (
        <Button
          className="justify-self-end"
          disabled={!value.trim()}
          type="submit"
        >
          添加
        </Button>
      )}
    </form>
  );
}
