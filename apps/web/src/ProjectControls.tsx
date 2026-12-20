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
  return (
    <div data-suo-slot="project-controls" className="grid w-full min-w-0 gap-2">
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
          绑定 SSH 目录
        </Button>
      )}
      {!row.directory && row.projectKind === "folder" && (
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            const directory = await askValue("绑定项目目录", "", {
              message: "输入本机目录的绝对路径，连接后可以在此新建聊天。",
              accept: "绑定",
            });
            if (directory)
              await action(chat.id, "project.bind", {
                ...args,
                directory,
                confirmed: true,
              });
          }}
        >
          绑定目录
        </Button>
      )}
      <Label>
        主动策略
        <NativeSelect
          aria-label={`${row.title}的主动策略`}
          value={row.proactive}
          onChange={(e) =>
            action(chat.id, "project.configure", {
              ...args,
              proactive: e.target.value,
            })
          }
        >
          <NativeSelectOption value="off">关闭</NativeSelectOption>
          <NativeSelectOption value="learn">仅学习</NativeSelectOption>
          <NativeSelectOption value="do">学习并行动</NativeSelectOption>
        </NativeSelect>
      </Label>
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
            confirmAction("解除绑定并撤销该项目的授权？", () =>
              action(chat.id, "project.unbind", args),
            )
          }
        >
          解除绑定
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
