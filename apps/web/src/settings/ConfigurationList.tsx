import { DeleteRule } from "../tree/DeleteRule";
import { askValue } from "../components/Decision";
import { Button } from "../components/ui/button";
import { flash, timestamp } from "../api/api";
import { stateLabels } from "../../../../packages/contracts/labels.ts";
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
            {kind === "rule" && "全局规则 · "}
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
              {advanced && (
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
              {(kind !== "skill" || row.kindName !== "program") && (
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
