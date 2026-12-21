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
import { useLibrary } from "./queries";
import { labelOf } from "../../../packages/contracts/labels.ts";
import { workspaceLevels } from "../../../packages/contracts/workspace.ts";
import { useBackendControls } from "./useBackendControls";
import { type PanelState } from "./usePanel";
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
  const defaultWorker = workers.includes(agent) ? agent : workers[0] || "";
  const [workerBackend, setWorkerBackend] = useState(defaultWorker);
  const [workerModel, setWorkerModel] = useState("");
  const [workerEffort, setWorkerEffort] = useState("");
  const workerControls = useBackendControls(
    panel === "任务" ? workerBackend : "",
    workerModel,
    workerEffort,
  );
  const library = useLibrary(panel === "任务");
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
          files: fields.getAll("file"),
          auto: args.auto === "on",
          ...(panel === "任务"
            ? {
                ...(workerModel ? { model: workerModel } : {}),
                ...(workerEffort ? { effort: workerEffort } : {}),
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
        setWorkerModel("");
        setWorkerEffort("");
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
      <div className="row">
        <Input
          autoFocus={!!onSaved}
          required
          name="title"
          aria-label={panel + "名称"}
          placeholder={"添加" + panel}
          value={value}
          onValueChange={set}
          maxLength={4000}
        />
        {!onSaved && <Button type="submit">添加</Button>}
      </div>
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
            <NativeSelect aria-label="日程类型" name="scheduleKind">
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
      {panel === "任务" && (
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
              <NativeSelect aria-label="执行方式" name="relation">
                <NativeSelectOption value="worker">临时执行</NativeSelectOption>
                <NativeSelectOption value="sub">子聊天</NativeSelectOption>
                <NativeSelectOption value="new">独立聊天</NativeSelectOption>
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
            {(library.data?.files ?? [])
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
