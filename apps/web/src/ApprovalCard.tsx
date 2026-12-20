import { commandWarning } from "../../../packages/contracts/permissions.ts";
import "./approval.css";
import { useState } from "react";
import { FolderOpen, ShieldCheck } from "lucide-react";
import {
  directoryPermission as labels,
  directoryFields,
} from "../../../packages/contracts/workspace.ts";
import { api, refresh, timestamp, type Item, type Snapshot } from "./api";
import { Values } from "./Values";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";

export function ApprovalCard({ row, data }: { row: Item; data: Snapshot }) {
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState("");
  const { workspace, directory, args, shell, taskId, hostKey } = row.details;
  const task = taskId && data.tasks.find((t) => t.id === taskId);
  const needsPath = workspace && !directory;
  const chat = data.chats.find((c) => c.id === row.chat);
  async function decide(allow: boolean, bind = false, persist = false) {
    if (busy) return;
    setBusy(true);
    try {
      await api(`approvals/${row.id}/decision`, {
        allow,
        persist,
        hash: row.hash,
        expectedRevision: row.revision,
        ...(bind ? { bind } : {}),
        ...(allow && needsPath ? { directory: path.trim() } : {}),
      });
    } catch {
      // The API reports the reason. Keep the user's input for corrections.
      setBusy(false);
    } finally {
      refresh();
    }
  }
  const disabled = busy || (needsPath && !path.trim());
  return (
    <section className="approval-card" aria-label={row.title}>
      <div className="flex items-center gap-2">
        {workspace ? <FolderOpen size={18} /> : <ShieldCheck size={18} />}
        <strong>{row.title}</strong>
      </div>
      <small>
        {chat?.title || "聊天已删除"} ·{" "}
        {timestamp(row.expires, data.preferences.timezone)} 失效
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
          {data.connectors.find((c) => c.id === row.details.connector)?.title ||
            "已断开"}
        </p>
      )}
      {directory && (
        <div>
          目录 · <bdi className="font-mono text-sm">{directory}</bdi>
        </div>
      )}
      {hostKey ? null : workspace ? (
        <>
          {directoryFields(row.details).map(([label, value]) => (
            <div key={label}>
              {label} · <bdi>{value}</bdi>
            </div>
          ))}
          {needsPath && (
            <Input
              aria-label="项目目录"
              value={path}
              onChange={(event) => setPath(event.target.value)}
              placeholder="填写绝对路径或以 ~/ 开头的目录"
              autoComplete="off"
            />
          )}
          <small>
            {labels.note(workspace.access)}
            {labels.binding}
          </small>
        </>
      ) : shell ? (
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
        <p>删除只影响当前聊天，保留以往的执行记录。</p>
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
          {labels.deny}
        </Button>
        <Button size="sm" disabled={disabled} onClick={() => decide(true)}>
          {hostKey ? "信任此指纹" : workspace ? labels.once : "批准一次"}
        </Button>
        {row.details.persistent && (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            data-agent-confirm="在此项目持续允许这类操作"
            onClick={() => decide(true, false, true)}
          >
            始终允许在
            {data.projects.find((p) => p.id === row.details.projectId)?.title}中
            {row.details.effectTitle}
          </Button>
        )}
        {workspace && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => decide(true, true)}
          >
            {labels.bind}
          </Button>
        )}
      </div>
    </section>
  );
}
