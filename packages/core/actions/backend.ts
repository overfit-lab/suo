import { ensure } from "../../storage/index.ts";
import type { Suo } from "../index.ts";

/** 校验聊天所选的助手或模型仍然可用。 */
export function backend(core: Suo, name: string) {
  ensure(
    core.runtime.installed().includes(name) ||
      (name.startsWith("pi/") && core.runtime.availableModels().includes(name)),
    "找不到所选助手，请刷新助手列表",
  );
  return name;
}
