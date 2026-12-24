import { postMessage } from "../contracts/index.ts";
import { resolveConversationModel } from "../context/modelSettings.ts";
import { ensure } from "../storage/index.ts";
import type { Conversations } from "./index.ts";

export function sendMessage(this: Conversations, 
  id: string,
  input: unknown,
  source = "web",
  origin?: {
    cause: string;
    correlationId?: string;
    agent?: string;
    model?: string;
    effort?: string;
    taskId?: string;
    runId?: string;
  },
) {
  const body = postMessage.parse(input);
  return this.s.once("msg:" + id + ":" + body.clientMessageId, body, () => {
    const conversation = this.s.need(id, "conversation");
    ensure(
      !conversation.archived,
      "Restore the archived conversation first",
      409,
    );
    ensure(
      body.historyRevision === undefined ||
        body.historyRevision === (conversation.historyRevision || 0),
      "Conversation was rewound; check the context before sending",
      409,
    );
    const quote = body.replyTo ? this.s.msg(body.replyTo) : null;
    ensure(
      !quote || quote.conversationId === id,
      "Quote does not belong to this conversation",
    );
    for (const file of body.attachmentIds)
      ensure(
        this.s.need(file, "file").conversationId === id,
        "Attachment does not belong to this conversation",
      );
    const target = resolveConversationModel(
      this.s.prefs(),
      conversation,
      origin?.agent,
    );
    const parentId = conversation.parentId;
    const parent =
      source === "delegate" && parentId ? this.s.get(parentId) : undefined;
    const message = this.s.add(
      id,
      "user",
      body.text,
      {
        target: {
          ...target,
          model: origin?.model ?? target.model,
          effort: origin?.effort ?? target.effort,
        },
        returnTo: parent && {
          id: parent.id,
          historyRevision: parent.historyRevision,
          permission: parent.permission,
        },
        files: body.attachmentIds,
        replyTo: body.replyTo,
        clientMessageId: body.clientMessageId,
        ...origin,
      },
      source,
      "queued",
    );
    return {
      messageId: message.id,
      seq: message.seq,
      conversationId: id,
      eventCursor: this.s.cursor(),
    };
  });
}
