import { digest } from "../storage/index.ts";
import type { Stage } from "../contracts/learning.ts";

export const renamedStages = new Map<string, Stage>([
  ["quiet_review", "memory_consolidation"],
  ["dreaming", "tree_evolution"],
]);

export function learningStateId(chatId: string, projectId?: string) {
  return "learning_" + digest([chatId, projectId, "all"]);
}
