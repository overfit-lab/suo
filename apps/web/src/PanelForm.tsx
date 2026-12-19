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
  const [projectKind, setProjectKind] = useState("local");
  const project = data.projects.find(
    (row) => row.id === chat.projectId && row.directory,
  );
  const workspace = project ? "项目目录" : "默认工作区";
  const handoff =
    project &&
    project.projectChat !== chat.id &&
    (access === "write" || access === "shell");
  const target =
    handoff && data.chats.find((row) => row.id === project.projectChat);
  return (
    <>
      {" "}
      {submit[panel] && (
        <form
          className="create-item"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const args = Object.fromEntries(new FormData(form));
            await action(chat.id, submit[panel], {
              ...args,
              ...(panel === "记忆" ? { key: args.key || undefined } : {}),
              files: new FormData(form).getAll("file"),
              auto: args.auto === "on",
              ...(panel === "任务"
                ? {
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
            setProjectKind("local");
            archive(false);
            if (calendar)
              selectDate(DateTime.fromISO(String(args.at), { zone }));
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
              onChange={(e) => set(e.target.value)}
              maxLength={4000}
            />
          ) : (
            <div className="row">
              <Input
                autoFocus={!!onSaved}
                required
                name="title"
                placeholder={"添加" + panel}
                value={value}
                onChange={(event) => set(event.target.value)}
                maxLength={4000}
              />
              {!onSaved && <Button type="submit">添加</Button>}
            </div>
          )}
          {panel === "记忆" && <MemoryFields chat={chat} />}
          {panel === "项目" && (
            <>
              <NativeSelect
                aria-label="项目类型"
                name="kind"
                value={projectKind}
                onChange={(event) => setProjectKind(event.target.value)}
              >
                <NativeSelectOption value="local">本地目录</NativeSelectOption>
                <NativeSelectOption value="ssh">SSH 主机</NativeSelectOption>
              </NativeSelect>
              {projectKind === "ssh" && (
                <>
                  <div className="row">
                    <Input
                      required
                      name="target"
                      placeholder="主机地址"
                      autoComplete="off"
                    />
                    <Input
                      name="port"
                      type="number"
                      min={1}
                      max={65535}
                      defaultValue={22}
                      aria-label="SSH 端口"
                    />
                  </div>
                  <div className="row">
                    <Input
                      name="user"
                      placeholder="用户名（可选）"
                      autoComplete="off"
                    />
                    <Input
                      required
                      name="folder"
                      placeholder="远端目录绝对路径"
                      autoComplete="off"
                    />
                  </div>
                </>
              )}
            </>
          )}
          {panel === "日程" && (
            <>
              <div className="row">
                <Input
                  type="datetime-local"
                  required
                  name="at"
                  key={date.toISODate()}
                  aria-label="提醒时间"
                  defaultValue={(date.hasSame(
                    DateTime.now().setZone(zone),
                    "day",
                  )
                    ? DateTime.now().setZone(zone).plus({ hours: 1 })
                    : date.set({ hour: 9, minute: 0 })
                  ).toFormat("yyyy-MM-dd'T'HH:mm")}
                />
                <NativeSelect aria-label="重复频率" name="repeat">
                  <NativeSelectOption value="once">一次</NativeSelectOption>
                  <NativeSelectOption value="daily">每天</NativeSelectOption>
                  <NativeSelectOption value="weekdays">
                    工作日
                  </NativeSelectOption>
                  <NativeSelectOption value="weekly">每周</NativeSelectOption>
                </NativeSelect>
              </div>
              <Collapsible>
                <CollapsibleTrigger>会议选项</CollapsibleTrigger>
                <CollapsibleContent
                  forceMount
                  className="data-[state=closed]:hidden"
                >
                  <Label>
                    <Checkbox name="meeting" />
                    设为单次会议，提前十分钟检查冲突
                  </Label>
                  <Label>
                    时长（分钟）
                    <Input
                      type="number"
                      defaultValue={30}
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
              <CollapsibleContent
                forceMount
                className="data-[state=closed]:hidden"
              >
                <Label>
                  <Checkbox
                    disabled={!handoff && !workers.length}
                    name="auto"
                  />{" "}
                  添加后立即执行
                </Label>
                {target ? (
                  <p>
                    执行对话 · {target.title} ·{" "}
                    {labelOf(target.backend || preferences["agent.default"])}
                  </p>
                ) : (
                  <div className="row">
                    <NativeSelect
                      defaultValue={
                        workers.includes(agent) ? agent : workers[0]
                      }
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
                      <NativeSelectOption value="worker">
                        临时执行
                      </NativeSelectOption>
                      <NativeSelectOption value="sub">
                        子聊天
                      </NativeSelectOption>
                      <NativeSelectOption value="new">
                        独立聊天
                      </NativeSelectOption>
                    </NativeSelect>
                  </div>
                )}
                <p>
                  执行助手会收到任务内容和选中的附件。可以单独授权它使用以下能力。
                </p>
                <Label>
                  <Checkbox name="web" />
                  允许联网查阅资料
                </Label>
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
                <p>
                  {project
                    ? "项目修改由项目对话处理。"
                    : "文件和命令使用默认工作区。"}
                  外部助手自带的工具由其自身管理。
                </p>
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
      )}
    </>
  );
}
