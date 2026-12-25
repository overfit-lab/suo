import { commandWarning } from "../../../../packages/contracts/permissions.ts";
import type { ApprovalScope } from "../../../../packages/contracts/approvals.ts";
import "./approval.css";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { api, refresh, timestamp, type Item, type ShellSnapshot } from "../api/api";
import { keysForDomains } from "../api/queryKeys";
import { useAutomation, useWork } from "../api/queries";
import { Values } from "./Values";
import { Button } from "../components/ui/button";

export function ApprovalCard({
  row,
  data,
}: {
  row: Item;
  data: ShellSnapshot;
}) {
  const [busy, setBusy] = useState(false);
  const { directory, args, shell, taskId, hostKey } = row.details;
  const workQuery = useWork(Boolean(taskId));
  const automation = useAutomation(row.type === "mcp");
  const task = taskId && workQuery.data?.tasks.find((t) => t.id === taskId);
  const chat = data.conversations.find((c) => c.id === row.conversationId);
  async function decide(allow: boolean, scope: ApprovalScope = "once") {
    if (busy) return;
    setBusy(true);
    try {
      await api(`approvals/${row.id}/decision`, {
        allow,
        scope,
        hash: row.hash,
        expectedRevision: row.revision,
      });
    } catch {
      setBusy(false);
    } finally {
      void refresh(keysForDomains("shell", "inbox", "inboxPopover", "work", "automation"));
    }
  }
  return (
    <section className="approval-card" aria-label={row.title}>
      <div className="flex items-center gap-2">
        <ShieldCheck size={18} />
        <strong>{row.title}</strong>
      </div>
      <small>
        {chat?.title || "聊天已删除"} ·{" "}
        {row.expires === null
          ? "等待审批"
          : `${timestamp(row.expires, data.preferences.timezone)} 失效`}
      </small>
      {task && <p>任务 · {task.title}</p>}
      {hostKey && (
        <>
          <p>
            SSH 主机 ·{" "}
            <bdi>
              {hostKey.user ? hostKey.user + "@" : ""}
              {hostKey.target}:{hostKey.port}
            </bdi>
          </p>
          <div>
            主机密钥指纹 ·{" "}
            <bdi className="font-mono text-sm">{hostKey.fingerprint}</bdi>
          </div>
          <small>确认后信任此主机密钥指纹，之后指纹变化会拒绝连接。</small>
        </>
      )}
      {row.type === "mcp" && (
        <p>
          应用 ·{" "}
          {(automation.data?.connectors ?? []).find(
            (c) => c.id === row.details.connector,
          )?.title || "已断开"}
        </p>
      )}
      {directory && (
        <div>
          目录 · <bdi className="font-mono text-sm">{directory}</bdi>
        </div>
      )}
      {hostKey ? null : shell ? (
        <>
          <pre className="approval-command" dir="ltr">
            <code>{args.command}</code>
          </pre>
          <small>
            {args.background && "后台运行 · "}
            {commandWarning}
          </small>
        </>
      ) : row.details.name === "tree_remove" ? (
        <p>删除将从行为树中移除该规则，保留以往的执行记录。</p>
      ) : (
        <Values value={args ?? row.details} />
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => decide(false)}
        >
          拒绝
        </Button>
        <Button
          size="sm"
          disabled={busy}
          data-agent-confirm="批准本次操作"
          onClick={() => decide(true)}
        >
          {hostKey ? "信任此指纹" : "批准一次"}
        </Button>
        {row.details.persistent && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            data-agent-confirm="在此聊天持续允许这类操作"
            onClick={() => decide(true, "session")}
          >
            此聊天允许{row.details.effectTitle}
          </Button>
        )}
        {row.details.persistent && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            data-agent-confirm="在此项目持续允许这类操作"
            onClick={() => decide(true, "project")}
          >
            始终允许在
            {data.projects.find((p) => p.id === row.details.projectId)?.title}中
            {row.details.effectTitle}
          </Button>
        )}
      </div>
    </section>
  );
}
