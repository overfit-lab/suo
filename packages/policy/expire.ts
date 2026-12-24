import { mainConversationId } from "../contracts/conversation.ts";
import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { enqueue } from "../events/index.ts";

export function expireApproval(store: Store, approval: Item) {
  store.tx(() => {
    if (store.get(approval.id)?.status !== "pending") return;
    store.patch(approval.id, { status: "expired" });
    const op =
      approval.type === "mcp" && approval.details?.operationId
        ? store.get(String(approval.details.operationId))
        : undefined;
    if (op?.approval === approval.id && op.status === "waiting_approval")
      store.patch(op.id, { status: "expired" });
    enqueue(store, approval.conversationId || mainConversationId, {
      kind: "approval.expired",
      id: approval.id,
      source: "approval",
      correlationId: approval.details?.runId,
    });
  });
}
