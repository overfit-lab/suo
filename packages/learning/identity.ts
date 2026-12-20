import { digest } from "../storage/index.ts";

export function learningStateId(
  chatId: string,
  projectId: string,
  scope: unknown,
) {
  return "learning_" + digest([chatId, projectId, scope]);
}
