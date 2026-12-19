import { DeleteRule } from "./DeleteRule";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { Label } from "./components/ui/label";
import { Checkbox } from "./components/ui/checkbox";
import { askValue, confirmChoice } from "./components/Decision";
import { ruleScope } from "./api";
import { Button } from "./components/ui/button";
import { api, flash, type Item, timestamp } from "./api";
import { stateLabels } from "../../../packages/contracts/labels.ts";
import { type ConfigurationState, json } from "./useConfiguration";
export function ConfigurationList({
  data,
  chat,
  draft,
  advanced,
  kind,
  edit,
  set,
  busy,
  rows,
  run,
  open,
  children,
}: ConfigurationState & { children?: React.ReactNode }) {
  return (
    <>
      {rows.map((row) => (
        <section key={row.id}>
          <div className="row">
            <strong>
              {row.title} {advanced && row.version && "v" + row.version}
            </strong>
            <small>
              {kind !== "skill" && stateLabels[row.status]}{" "}
              {kind !== "history" && (row.enabled ? "已启用" : "未启用")}
            </small>
          </div>
          <small>
            {kind === "rule" && `${ruleScope(data, row)} · `}
            {timestamp(row.updated)}
          </small>
          <p className="whitespace-pre-wrap">
            {advanced
              ? row.error || row.description || row.spec?.on || row.event
              : row.error
                ? "处理时遇到问题，请检查配置。"
                : row.description}
          </p>
          {children}
          {kind === "history" ? (
            <pre>{json(row.trace)}</pre>
          ) : (
            <fieldset disabled={busy} className="actions">
              {advanced && kind !== "mcp" && (
                <Button size="sm" variant="outline" onClick={() => open(row)}>
                  查看与编辑
                </Button>
              )}
              {kind === "rule" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const input = await askValue(
                      "模拟事件，仅回放决策",
                      json({ kind: row.spec.on, title: row.title }),
                      { json: true, accept: "回放" },
                    );
                    if (input)
                      try {
                        void run("test", row, { event: JSON.parse(input) });
                      } catch {
                        flash("事件格式无效");
                      }
                  }}
                >
                  模拟回放
                </Button>
              )}
              {kind === "mcp" && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const info = await api("connectors/" + row.id);
                      if (
                        await confirmChoice(
                          "仅运行你信任的连接。请核对配置后继续。",
                          {
                            title: "连接应用",
                            detail:
                              info.config.url ||
                              [info.config.command, ...info.config.args].join(
                                " ",
                              ),
                            accept: "运行并发现工具",
                          },
                        )
                      )
                        await run("test", row);
                    }}
                  >
                    测试连接
                  </Button>
                  {row.tools?.length > 0 && (
                    <Collapsible className="w-full">
                      <CollapsibleTrigger>工具授权</CollapsibleTrigger>
                      <CollapsibleContent>
                        {row.tools.map((tool: any) => (
                          <Label key={tool.name}>
                            <Checkbox
                              checked={row.allowed.includes(tool.name)}
                              onCheckedChange={(checked) =>
                                run("authorize", row, {
                                  allowed:
                                    checked === true
                                      ? [...row.allowed, tool.name]
                                      : row.allowed.filter(
                                          (name: string) => name !== tool.name,
                                        ),
                                })
                              }
                            />
                            {tool.name} · {tool.description}
                          </Label>
                        ))}
                      </CollapsibleContent>
                    </Collapsible>
                  )}
                </>
              )}
              {(kind !== "skill" || row.kindName !== "program") &&
                (kind !== "mcp" || row.enabled) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => run(row.enabled ? "disable" : "enable", row)}
                  >
                    {row.enabled ? "停用" : "启用"}
                  </Button>
                )}
              {kind === "rule" && (
                <DeleteRule
                  chat={chat}
                  data={data}
                  rule={row}
                  dirty={draft?.id === row.id}
                  deleted={() => {
                    if (draft?.id === row.id) edit(null);
                    set(null);
                  }}
                />
              )}
              {advanced && row.version > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    const version = Number(
                      await askValue("恢复到版本", String(row.version - 1), {
                        accept: "恢复",
                      }),
                    );
                    if (version) void run("rollback", row, { version });
                  }}
                >
                  回滚
                </Button>
              )}
            </fieldset>
          )}
        </section>
      ))}
    </>
  );
}
