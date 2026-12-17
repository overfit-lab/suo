import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "./components/ui/collapsible";
import { X, ArrowUpRight } from "lucide-react";
import { IconButton } from "./components/Actions";
import { Button } from "./components/ui/button";
import { action, type Item } from "./api";
import { labelOf } from "../../../packages/contracts/labels.ts";
import type { Workspace } from "./main";
export function Details({
  close,
  chat,
  show,
  data,
  go,
}: Workspace & { close: () => void }) {
  const run = data.runs.find((row) => row.chat === chat.id);
  return (
    <aside className="details">
      <header>
        聊天详情
        <IconButton label="关闭详情" onClick={close}>
          <X />
        </IconButton>
      </header>
      <h3>{chat.title}</h3>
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
      <p>{labelOf(chat.backend || data.preferences["agent.default"])}</p>
      {chat.parentId && (
        <Button variant="outline" onClick={() => go(chat.parentId)}>
          返回父聊天
        </Button>
      )}
      {["话题", "文件", "任务", "项目", "记忆", "自动化"].map((name) => (
        <Button
          variant="plain"
          size="plain"
          className="line"
          key={name}
          onClick={() => show(name)}
        >
          {name}
          <ArrowUpRight />
        </Button>
      ))}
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
      {run && run.context?.sources?.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger>上次回复参考的消息</CollapsibleTrigger>
          <CollapsibleContent>
            {run.context.sources.map((id: string, index: number) => (
              <Button
                variant="plain"
                size="plain"
                className="line"
                key={id}
                onClick={() => {
                  close();
                  go(chat.id, id);
                }}
              >
                原文 {index + 1}
                <ArrowUpRight />
              </Button>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </aside>
  );
}
