import { X, ArrowUpRight, FileText, ListChecks } from "lucide-react";
import { IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { action, ended, download, type Item } from "./api";
import { labelOf } from "../../../packages/contracts/labels.ts";
import type { Workspace } from "./main";
export function Details({
  close,
  chat,
  show,
  openChild,
  openProjects,
  draft,
  data,
  go,
}: Workspace & { close: () => void }) {
  const current = (item: Item) => item.chat === chat.id;
  const tasks = data.tasks.filter((t) => current(t) && !ended(t));
  const files = data.files.filter(current);
  const project = data.projects.find(
    (p) => p.id === (chat.id === "main" ? draft.mainProject : chat.projectId),
  );
  const focus = data.topics.find((t) => t.id === chat.focus);
  return (
    <aside className="details">
      <header>
        聊天详情
        <IconButton label="关闭详情" onClick={close}>
          <X />
        </IconButton>
      </header>
      <h3>{chat.title}</h3>
      <p>{labelOf(chat.backend || data.preferences["agent.default"])}</p>
      {project && (
        <Button
          className="line"
          variant="plain"
          size="plain"
          onClick={() => openProjects(project.id)}
        >
          项目 · {project.title}
          <ArrowUpRight />
        </Button>
      )}
      {chat.copy && <p>隔离副本 · {chat.copy.directory}</p>}
      {data.commitments
        .filter((row: Item) => row.chat === chat.id && row.status === "active")
        .map((row: Item) => (
          <section key={row.id}>
            <strong>待跟进 · {row.title}</strong>
            <p>{row.next}</p>
            <Button
              variant="outline"
              onClick={() =>
                action(chat.id, "commitment.close", { id: row.id })
              }
            >
              标记完成
            </Button>
          </section>
        ))}
      {chat.parentId && (
        <Button variant="outline" onClick={() => go(chat.parentId)}>
          返回父聊天
        </Button>
      )}
      <section>
        <Button
          className="line"
          size="plain"
          variant="plain"
          onClick={() => show("话题")}
        >
          话题<small className="truncate">{focus?.title || "自动识别"}</small>
          <ArrowUpRight />
        </Button>
        <Button
          className="line"
          size="plain"
          variant="plain"
          onClick={() => show("记忆")}
        >
          管理记忆
          <ArrowUpRight />
        </Button>
      </section>
      {!!tasks.length && (
        <section>
          <strong>待处理任务 · {tasks.length}</strong>
          {tasks.slice(0, 4).map((t) => (
            <Button
              key={t.id}
              variant="plain"
              size="plain"
              className="line"
              onClick={() => openChild("任务", t.id)}
            >
              <ListChecks />
              <span className="truncate">{t.title}</span>
              <ArrowUpRight />
            </Button>
          ))}
          {tasks.length > 4 && (
            <Button variant="ghost" size="sm" onClick={() => show("任务")}>
              查看全部任务
            </Button>
          )}
        </section>
      )}
      {!!files.length && (
        <section>
          <strong>最近文件</strong>
          {files.slice(0, 4).map((f) => (
            <a key={f.id} className="line" href={download(f.id)}>
              <FileText />
              <span className="truncate">{f.title}</span>
            </a>
          ))}
          {files.length > 4 && (
            <Button variant="ghost" size="sm" onClick={() => show("文件")}>
              查看全部文件
            </Button>
          )}
        </section>
      )}
      {data.topics
        .filter((row) => row.chat === chat.id && row.checkpoint)
        .map((row) => (
          <section key={row.id}>
            <strong>{row.title}</strong>
            <p>{row.checkpoint}</p>
            {(row.decisions || [])
              .filter((item: any) => item.source)
              .map((item: any, index: number) => (
                <Button
                  variant="outline"
                  size="sm"
                  key={item.source + index}
                  onClick={() => {
                    close();
                    go(chat.id, item.source);
                  }}
                >
                  原文 {index + 1}
                </Button>
              ))}
          </section>
        ))}
    </aside>
  );
}
