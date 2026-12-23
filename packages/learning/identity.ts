import { digest } from "../storage/index.ts";

export function learningStateId(chatId: string, projectId?: string) {
  return "learning_" + digest([chatId, projectId, "all"]);
}
