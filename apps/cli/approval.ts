import { commandWarning } from "../../packages/contracts/permissions.ts";
import type { Interface } from "node:readline/promises";
import type { Item } from "../../packages/contracts/index.ts";
import {
  directoryPermission as labels,
  directorySummary,
} from "../../packages/contracts/workspace.ts";

export async function promptApproval(approval: Item, rl: Interface | null) {
  const { workspace, directory, args } = approval.details;
  console.error("\n" + JSON.stringify(approval.title));
  if (workspace) {
    console.error(directorySummary(approval.details));
    if (workspace.canBind) console.error(labels.binding);
  } else {
    if (approval.details.shell) console.error(commandWarning);
    if (directory) console.error("目录 · " + JSON.stringify(directory));
    console.error(JSON.stringify(args ?? {}, null, 2));
  }
  if (!rl) {
    console.error("请在梭的当前聊天或收件箱处理审批。");
    return;
  }
  if (!workspace)
    return {
      allow:
        (await rl.question("仅批准这次操作？[y/N] ")).trim().toLowerCase() ===
        "y",
    };
  const selected = directory
    ? undefined
    : (await rl.question("项目目录（留空拒绝） ")).trim();
  if (selected === "") return { allow: false };
  const response = (
    await rl.question(
      `y ${labels.once}${workspace.canBind ? ` / b ${labels.bind}` : ""} / N ${labels.deny} `,
    )
  )
    .trim()
    .toLowerCase();
  const bind = response === "b" && workspace.canBind;
  return { allow: response === "y" || bind, bind, directory: selected };
}
