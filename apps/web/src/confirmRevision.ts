import { rewindNotice } from "../../../packages/contracts/workspace";
import type { Message } from "./api";
import { confirmChoice } from "./components/Decision";

export type Revision = "edit" | "retry" | "rewind";

export function confirmRevision(
  mode: Revision,
  row: Message,
  tail: Message,
  hasDraft: boolean,
) {
  if (mode === "edit") return true;
  if (mode === "retry")
    return confirmChoice(
      "发送失败的提问会原地重试。已送达的提问会在分叉中重新执行。请先核实上次执行的操作。",
      { title: "重新生成回复？", accept: "重新生成" },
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
