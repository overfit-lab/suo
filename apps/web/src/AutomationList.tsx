import { DeleteRule } from "./DeleteRule";
import { SampleFields } from "./SampleFields";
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
import { type AutomationState, json, eventNames } from "./useAutomation";
export function AutomationList({
  data,
  chat,
  draft,
  advanced,
  setTrigger,
  trial,
  setTrial,
  tab,
  edit,
  result,
  set,
  proof,
  verify,
  busy,
  rows,
  run,
  open,
}: AutomationState) {
  return (
    <>
      {" "}
      {rows.map((row) => (
        <section key={row.id}>
          <div className="row">
            <strong>
              {row.title} {advanced && row.version && "v" + row.version}
            </strong>
            <small>
              {stateLabels[row.status]}{" "}
              {tab !== 3 && (row.enabled ? "已启用" : "未启用")}
            </small>
          </div>
          <small>
            {tab === 0 && `${ruleScope(data, row)} · `}
            {timestamp(row.updated)}
          </small>
          <p>
            {advanced
              ? row.error || row.description || row.spec?.on || row.event
              : row.error
                ? "处理时遇到问题，请检查输入或暂停这条规则。"
                : row.description || eventNames[row.spec?.on || row.event]}
          </p>
          {!advanced && tab === 0 && (
            <RuleSummary row={row} edit={edit} setTrigger={setTrigger} />
          )}
          {!advanced && tab === 1 && row.kindName === "program" && (
            <>
              {row.localTrusted && (
                <p>此技能有权访问本机文件和网络，请仅运行你信任的技能。</p>
              )}
              {!row.tested?.ok ? (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => run("test", row)}
                >
                  检查示例
                </Button>
              ) : trial?.id !== row.id ? (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={async () => {
                    const info = await api("skills/" + row.id);
                    const input = info.examples?.[0]?.input;
                    if (input === undefined)
                      return flash("请在聊天里让梭为此技能补充样本。");
                    verify(null);
                    set(null);
                    setTrial({ id: row.id, input });
                  }}
                >
                  用自己的数据试一试
                </Button>
              ) : (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!proof && !busy)
                      void run("verify", row, { input: trial.input });
                  }}
                >
                  <SampleFields
                    value={trial.input}
                    edit={
                      proof || busy
                        ? undefined
                        : (input) => setTrial({ id: row.id, input })
                    }
                  />
                  {proof?.id === row.id ? (
                    <>
                      <SampleFields
                        label="处理结果"
                        value={result.data ?? result}
                      />
                      <p>确认结果正确后，这个技能可以用于自动处理。</p>
                      <div className="row">
                        {[true, false].map((passed) => (
                          <Button
                            key={String(passed)}
                            disabled={busy}
                            variant={passed ? "default" : "outline"}
                            onClick={() =>
                              run("confirm", row, { run: proof.run, passed })
                            }
                          >
                            {passed ? "核验正确" : "结果有误"}
                          </Button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <Button disabled={busy} type="submit">
                      试运行
                    </Button>
                  )}
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() => {
                      setTrial(undefined);
                      verify(null);
                      set(null);
                    }}
                  >
                    取消
                  </Button>
                </form>
              )}
            </>
          )}
          {advanced && tab === 1 && row.kindName === "program" && (
            <Collapsible>
              <CollapsibleTrigger>版本与执行权限</CollapsibleTrigger>
              <CollapsibleContent>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    verify(null);
                    set(await api("skills/" + row.id + "/evidence"));
                  }}
                >
                  查看运行证据
                </Button>
                <p>SHA-256 · {row.hash}</p>
                <p>
                  已核验 {row.history.length} 次 ·{" "}
                  {row.localTrusted ? "本机执行" : data.sandbox}
                </p>
                {(row.localTrusted || data.sandbox === "unavailable") && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const info = await api("skills/" + row.id);
                      if (
                        row.localTrusted ||
                        (await confirmChoice(
                          "此版本将以当前系统用户权限运行，能读写本机文件及访问网络。请先核对程序、测试和检查器的完整源码。",
                          {
                            title: "授权本机执行",
                            detail: `program.mjs\n${info.program}\n\ntest.mjs\n${info.test}\n\ncheck.mjs\n${info.check || "未提供"}`,
                            accept: "仅信任此版本",
                            destructive: true,
                          },
                        ))
                      )
                        await run("trust", row, {
                          revoke: !!row.localTrusted,
                          hash: info.hash,
                          confirmed: true,
                        });
                    }}
                  >
                    {row.localTrusted ? "撤销本机授权" : "授权本机运行此版本"}
                  </Button>
                )}
              </CollapsibleContent>
            </Collapsible>
          )}
          {tab === 3 ? (
            advanced && <pre>{json(row.trace)}</pre>
          ) : (
            <fieldset disabled={busy} className="actions">
              {advanced && tab !== 2 && (
                <Button size="sm" variant="outline" onClick={() => open(row)}>
                  查看与编辑
                </Button>
              )}
              {advanced && tab === 0 && (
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
              {advanced && tab === 1 && row.kindName === "program" && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => run("test", row)}
                  >
                    自测
                  </Button>
                  {row.tested?.ok && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const input = await askValue(
                          "输入真实样本 JSON",
                          '{"row":{"amount":200}}',
                          { json: true, accept: "试运行" },
                        );
                        if (input)
                          try {
                            void run("verify", row, {
                              input: JSON.parse(input),
                            });
                          } catch {
                            flash("输入格式无效");
                          }
                      }}
                    >
                      试运行并核验
                    </Button>
                  )}
                </>
              )}
              {tab === 2 && (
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
              {(tab !== 2 || row.enabled) &&
                (advanced ||
                  tab !== 1 ||
                  row.kindName !== "program" ||
                  row.status === "effective" ||
                  row.enabled) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => run(row.enabled ? "disable" : "enable", row)}
                  >
                    {row.enabled ? "停用" : "启用"}
                  </Button>
                )}
              {tab === 0 && (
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
function RuleSummary({
  row,
  edit,
  setTrigger,
}: {
  row: Item;
  edit: (value: unknown) => void;
  setTrigger: (value: string) => void;
}) {
  const { root, on } = row.spec;
  const message =
    on === "message.received" &&
    root.type === "sequence" &&
    root.children.length === 2 &&
    root.children[0].path === "event.text" &&
    root.children[0].op === "eq" &&
    root.children[1].type === "remind";
  const meeting =
    on === "calendar.meeting_soon" &&
    root.type === "remind" &&
    root.template.startsWith("{{event.title}} · ");
  if (!message && !meeting) return null;
  const keyword = message ? root.children[0].value : undefined;
  const template = message
    ? root.children[1].template
    : root.template.slice("{{event.title}} · ".length);
  return (
    <>
      <p>
        {keyword && `「${keyword}」 → `}
        {template}
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setTrigger(on);
          edit({
            title: row.title,
            id: row.id,
            revision: row.revision,
            keyword,
            spec: row.spec,
            template,
          });
        }}
      >
        编辑规则
      </Button>
    </>
  );
}
