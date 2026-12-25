import { defaultProjectId } from "../../../../packages/contracts/project";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "../components/ui/collapsible";
import {
  NativeSelect,
  NativeSelectOption,
} from "../components/ui/native-select";
import { Label } from "../components/ui/label";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { DateTime } from "luxon";
import { Button } from "../components/ui/button";
import { action, flash } from "../api/api";
import { useLibrary } from "../api/queries";
import {
  workspaceModeLabels,
  workspaceModes,
} from "../../../../packages/contracts/conversation.ts";
import { labelOf } from "../../../../packages/contracts/labels.ts";
import { workspaceLevels } from "../../../../packages/contracts/workspace.ts";
import { useBackendControls } from "../shared/useBackendControls";
import { type PanelState } from "./usePanel";
import { Textarea } from "../components/ui/textarea";
export function PanelForm({
  onSaved,
  chat,
  data,
  panel,
  title,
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
  const [scheduledTask, setScheduledTask] = useState(false);
  const [access, setAccess] = useState("none");
  const defaultWorker = workers.includes(agent) ? agent : workers[0] || "";
  const [workerBackend, setWorkerBackend] = useState(defaultWorker);
  const [workerModel, setWorkerModel] = useState("");
  const [workerEffort, setWorkerEffort] = useState("");
  const workerControls = useBackendControls(
    panel === "tasks" ? workerBackend : "",
    workerModel,
    workerEffort,
  );
  const library = useLibrary(panel === "tasks");
  const project = data.projects.find((row) => row.id === chat.projectId);
  const hasDirectory = !!project?.binding && !!project?.directory;
  const workspace =
    project?.id === defaultProjectId
      ? project.title
      : project?.title || "项目目录";
  return (
    <form
      className="create-item"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const args = Object.fromEntries(fields);
        const files = fields.getAll("file") as string[];
        if (panel === "tasks") {
          const budget = Object.fromEntries(
            ["calls", "cost", "seconds"]
              .filter((key) => args[key])
              .map((key) => [key, Number(args[key])]),
          );
          await action(chat.id, "task.add", {
            title: String(args.title || "").trim(),
            goal: String(args.goal || "").trim(),
            projectId: project?.id ?? chat.projectId,
            workspaceMode:
              project?.projectKind === "ssh"
                ? "shared"
                : String(args.workspaceMode || "isolated"),
            capability: {
              workspace: String(args.workspace || "none"),
              web: args.web === "on",
              mcp: [],
              spawnSubagents: false,
            },
            auto: args.auto === "on",
            target: args.target,
            ...(workerBackend ? { backend: workerBackend } : {}),
            ...(workerModel ? { model: workerModel } : {}),
            ...(workerEffort ? { effort: workerEffort } : {}),
            files,
            ...(Object.keys(budget).length ? { budget } : {}),
          });
        } else {
          await action(chat.id, submit[panel], {
            ...args,
            files,
          });
        }
        set("");
        form.reset();
        setScheduledTask(false);
        setAccess("none");
        setWorkerModel("");
        setWorkerEffort("");
        archive(false);
        setDeleted(false);
        if (calendar) selectDate(DateTime.fromISO(String(args.at), { zone }));
        flash("已保存");
        onSaved?.();
      }}
    >
      {split && !onSaved && <h2>添加{title}</h2>}
      <small>
        当前聊天 · {chat.title}
        {panel === "calendar" ? " · " + preferences.timezone : ""}
      </small>
      <div className="row">
        <Input
          autoFocus={!!onSaved}
          required
          name="title"
          aria-label={title + "名称"}
          placeholder={"添加" + title}
          value={value}
          onValueChange={set}
          maxLength={4000}
        />
        {!onSaved && <Button type="submit">添加</Button>}
      </div>
      {panel === "calendar" && (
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
            <NativeSelect
              aria-label="日程类型"
              name="scheduleKind"
              onChange={(event) =>
                setScheduledTask(event.target.value === "task")
              }
            >
              <NativeSelectOption value="reminder">仅提醒</NativeSelectOption>
              <NativeSelectOption value="task">拉起助手执行</NativeSelectOption>
            </NativeSelect>
          </div>
          <Collapsible>
            <CollapsibleTrigger>结束时间与备注</CollapsibleTrigger>
            <CollapsibleContent keepMounted>
              <Label>
                结束时间
                <Input type="datetime-local" name="until" />
              </Label>
              <Label>
                备注
                <Textarea name="note" maxLength={8192} />
              </Label>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
      {chat.visibility === "private" &&
        (panel === "tasks" || (panel === "calendar" && scheduledTask)) && (
          <Label>
            目标对话
            <NativeSelect name="target" aria-label="目标对话">
              <NativeSelectOption value="current">
                在当前对话执行
              </NativeSelectOption>
              <NativeSelectOption value="new">新建对话执行</NativeSelectOption>
            </NativeSelect>
          </Label>
        )}
      {panel === "tasks" && (
        <Label>
          任务目标
          <Textarea
            name="goal"
            required
            maxLength={65536}
            placeholder="说明交给助手的目标和验收要求"
          />
        </Label>
      )}
      {panel === "tasks" && (
        <Collapsible>
          <CollapsibleTrigger>交给助手处理</CollapsibleTrigger>
          <CollapsibleContent keepMounted>
            <Label>
              <Checkbox disabled={!workers.length} name="auto" /> 添加后立即执行
            </Label>
            <div className="row">
              <NativeSelect
                value={workerBackend}
                name="backend"
                aria-label="执行助手"
                onChange={(event) => {
                  setWorkerBackend(event.target.value);
                  setWorkerModel("");
                  setWorkerEffort("");
                }}
              >
                {workers.map((id) => (
                  <NativeSelectOption key={id} value={id}>
                    {labelOf(id)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {workerControls.isExternal &&
              (workerControls.loading || workerControls.modelSupported) && (
                <Label>
                  模型
                  <NativeSelect
                    value={workerControls.modelValue}
                    aria-label="执行模型"
                    disabled={
                      workerControls.loading || !workerControls.modelSupported
                    }
                    onChange={(event) => {
                      setWorkerModel(event.target.value);
                      setWorkerEffort("");
                    }}
                  >
                    {workerControls.loading ? (
                      <NativeSelectOption value="">
                        正在获取模型列表…
                      </NativeSelectOption>
                    ) : (
                      workerControls.modelItems.map((item) => (
                        <NativeSelectOption key={item.value} value={item.value}>
                          {item.label}
                        </NativeSelectOption>
                      ))
                    )}
                  </NativeSelect>
                </Label>
              )}
            {workerBackend &&
              (workerControls.loading || workerControls.effortSupported) && (
                <Label>
                  思考强度
                  <NativeSelect
                    value={workerControls.effortValue}
                    aria-label="执行思考强度"
                    disabled={
                      workerControls.loading || !workerControls.effortSupported
                    }
                    onChange={(event) => setWorkerEffort(event.target.value)}
                  >
                    {workerControls.loading ? (
                      <NativeSelectOption value="">
                        正在获取支持档位…
                      </NativeSelectOption>
                    ) : (
                      workerControls.effortItems.map((item) => (
                        <NativeSelectOption key={item.value} value={item.value}>
                          {item.label}
                        </NativeSelectOption>
                      ))
                    )}
                  </NativeSelect>
                </Label>
              )}
            {hasDirectory && (
              <Label>
                工作方式
                <NativeSelect
                  name="workspaceMode"
                  defaultValue={
                    project?.projectKind === "ssh" ? "shared" : "isolated"
                  }
                  aria-label="工作方式"
                >
                  {workspaceModes
                    .filter(
                      (mode) =>
                        mode !== "isolated" || project?.projectKind !== "ssh",
                    )
                    .map((mode) => (
                      <NativeSelectOption key={mode} value={mode}>
                        {workspaceModeLabels[mode]}
                      </NativeSelectOption>
                    ))}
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
            {(library.data?.files ?? [])
              .filter((row) => row.conversationId === chat.id)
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
