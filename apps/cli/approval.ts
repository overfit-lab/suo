import { commandWarning } from "../../packages/contracts/permissions.ts";
import type { Interface } from "node:readline/promises";
import type { Item } from "../../packages/contracts/index.ts";

export async function promptApproval(approval: Item, rl: Interface | null) {
  const { directory, args } = approval.details;
  console.error("\n" + JSON.stringify(approval.title));
  if (approval.details.shell) console.error(commandWarning);
  if (directory) console.error("目录 · " + JSON.stringify(directory));
  console.error(JSON.stringify(args ?? {}, null, 2));
  if (!rl) {
    console.error("请在梭的当前聊天或收件箱处理审批。");
    return;
  }
  return {
    allow:
      (await rl.question("仅批准这次操作？[y/N] ")).trim().toLowerCase() === "y",
  };
}
