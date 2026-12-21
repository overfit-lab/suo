import {
  defaultProjectId,
  isDirectoryProject,
} from "../../../packages/contracts/project";
import { Button } from "./components/ui/button";
import { Label } from "./components/ui/label";
import { Input } from "./components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./components/ui/collapsible";
import { askValue, confirmAction } from "./components/Decision";
import { action, type Item } from "./api";
import type { Workspace } from "./main";
import { stateLabels } from "../../../packages/contracts/labels";
import { Choice, SettingRow } from "./SettingsParts";

const backgroundModes = [
  {
    value: "off",
    label: "仅响应对话",
    note: "只在你发送消息时回复，后台保持静默。",
  },
  {
    value: "learn",
    label: "自动复盘学习",
    note: "空闲时自动提炼该项目的记忆与技能，仅限只读操作。",
  },
  {
    value: "do",
    label: "自动学习并跟进",
    note: "空闲时自动复盘学习，并允许按约定或目录变动主动跟进。",
  },
] as const;

export function ProjectControls({
  row,
  work,
  time,
}: {
  row: Item;
  work: Workspace;
  time: (n: number) => string;
}) {
  const { data, chat } = work;
  const folder = isDirectoryProject(row.projectKind);
  const args = { id: row.id, expectedRevision: row.revision };
  const snapshots = data.snapshots.filter((item) => item.projectId === row.id);
  const norms = data.norms.filter((item) => item.projectId === row.id);
  const currentMode =
    backgroundModes.find((mode) => mode.value === row.proactive) ??
    backgroundModes[0];
  return (
    <div data-suo-slot="project-controls" className="grid w-full min-w-0 gap-3">
      {!folder && !row.binding && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            action(chat.id, "project.bind", { ...args, confirmed: true })
          }
        >
          重新连接项目
        </Button>
      )}
      {!row.directory && row.projectKind === "ssh" && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            action(chat.id, "project.bind", {
              ...args,
              confirmed: true,
            })
          }
        >
          连接 SSH 目录
        </Button>
      )}
      {!row.directory && row.projectKind === "folder" && (
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            const directory = await askValue("关联项目目录", "", {
              message: "输入本机目录的绝对路径，关联后即可在此新建聊天。",
              accept: "关联目录",
            });
            if (directory)
              await action(chat.id, "project.bind", {
                ...args,
                directory,
                confirmed: true,
              });
          }}
        >
          关联目录
        </Button>
      )}
      <SettingRow title="后台行为" note={currentMode.note}>
        <Choice
          label={`${row.title}的后台行为`}
          value={currentMode.value}
          options={backgroundModes.map(({ value, label }) => ({
            value,
            label,
          }))}
          change={(proactive) =>
            action(chat.id, "project.configure", {
              ...args,
              proactive,
            })
          }
        />
      </SettingRow>
      {folder && row.binding && (
        <Collapsible>
          <CollapsibleTrigger>
            自动检查
            {row.latestCheck &&
              ` · ${stateLabels[row.latestCheck.status] ?? "已记录"}`}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const check = new FormData(e.currentTarget).get("check");
                void action(chat.id, "project.configure", { ...args, check });
              }}
            >
              <Label>
                目录变化后执行
                <Input
                  name="check"
                  defaultValue={row.check ?? ""}
                  placeholder="留空关闭自动检查"
                  maxLength={4096}
                />
              </Label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                data-agent-confirm="保存自动执行的检查命令"
              >
                保存检查命令
              </Button>
            </form>
            {row.latestCheck && (
              <>
                <small>{time(row.latestCheck.at)}</small>
                <pre className="whitespace-pre-wrap break-all">
                  {row.latestCheck.outcome}
                </pre>
              </>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
      {row.projectKind === "folder" && row.binding && (
        <Collapsible>
          <CollapsibleTrigger>文件快照 · {snapshots.length}</CollapsibleTrigger>
          <CollapsibleContent>
            <Button
              size="sm"
              variant="outline"
              onClick={() => action(chat.id, "project.snapshot", args)}
            >
              保存文件快照
            </Button>
            {snapshots.map((item) => (
              <div className="row" key={item.id}>
                <small>{time(item.created)}</small>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    confirmAction(
                      "用这份快照恢复文件？恢复前会保存一份当前快照。",
                      () =>
                        action(chat.id, "snapshot.restore", {
                          id: item.id,
                          expectedRevision: item.revision,
                          confirmed: true,
                        }),
                    )
                  }
                >
                  恢复文件
                </Button>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
      {folder && row.binding && <ProgramRules row={row} chat={chat.id} />}
      {norms.map((n) => (
        <div className="row" key={n.id}>
          <small>始终允许 · {n.title}</small>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => action(chat.id, "norm.revoke", { id: n.id })}
          >
            撤销授权
          </Button>
        </div>
      ))}
      {row.id !== defaultProjectId && row.binding && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            confirmAction("断开与该项目的连接并撤销持续授权？", () =>
              action(chat.id, "project.unbind", args),
            )
          }
        >
          断开连接
        </Button>
      )}
    </div>
  );
}

function ProgramRules({ row, chat }: { row: Item; chat: string }) {
  const rules: { glob: string; level: "ask" | "allow" | "deny" }[] =
    row.programs ?? [];
  const labels = { ask: "每次询问", allow: "允许", deny: "停用" };
  const save = (programs: typeof rules) =>
    action(chat, "project.configure", {
      id: row.id,
      expectedRevision: row.revision,
      programs,
    });
  return (
    <Collapsible>
      <CollapsibleTrigger>程序权限 · {rules.length}</CollapsibleTrigger>
      <CollapsibleContent>
        {rules.map((rule, i) => (
          <div className="row" key={i}>
            <span>
              {rule.glob} · {labels[rule.level]}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => save(rules.filter((_, j) => j !== i))}
            >
              移除规则
            </Button>
          </div>
        ))}
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const data = new FormData(form);
            const glob = String(data.get("glob")).trim();
            void save([
              { glob, level: data.get("level") as keyof typeof labels },
              ...rules.filter((r) => r.glob !== glob),
            ]).then(() => form.reset());
          }}
        >
          <Label>
            程序名称
            <Input
              name="glob"
              required
              maxLength={256}
              placeholder="可用 * 匹配，如 python*"
            />
          </Label>
          <NativeSelect name="level" aria-label="程序权限" defaultValue="ask">
            {Object.entries(labels).map(([value, label]) => (
              <NativeSelectOption value={value} key={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <small>按列表顺序匹配，删除和对外操作仍遵循项目授权。</small>
          <Button
            size="sm"
            type="submit"
            variant="outline"
            data-agent-confirm="设置项目的程序权限"
          >
            添加规则
          </Button>
        </form>
      </CollapsibleContent>
    </Collapsible>
  );
}
