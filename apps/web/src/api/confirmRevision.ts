import { rewindNotice } from "../../../../packages/contracts/workspace";
import type { Message } from "./api";
import { confirmChoice } from "../components/Decision";

export type Revision = "retry" | "rewind";

export function confirmRevision(
  mode: Revision,
  row: Message,
  tail: Message,
  hasDraft: boolean,
) {
  if (mode === "retry")
    return confirmChoice(
      "这条提问未送达，将在原处重新发送。",
      { title: "重新发送提问？", accept: "重新发送" },
    );
  const removed = tail.seq - row.seq;
  const after = removed ? `及之后的 ${removed} 条消息` : "";
  const detail =
    row.role === "user"
      ? `移除这条提问${after}，把原文、引用和附件放回输入框。${hasDraft ? "这会替换当前草稿。" : ""}`
      : `保留这条回复，移除之后的 ${removed} 条消息。`;
  return confirmChoice(detail + rewindNotice, {
    title: "回退到这里？",
    accept: "确认回退",
    destructive: true,
  });
}
