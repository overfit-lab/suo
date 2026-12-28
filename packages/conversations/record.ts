import type {
  ConversationRecord,
  ForkPoint,
  WorkspaceMode,
} from "../contracts/conversation.ts";

type NewConversation = Pick<
  ConversationRecord,
  "title" | "named" | "projectId" | "permission"
> & {
  workspaceMode: WorkspaceMode;
  workspaceId?: string;
  parentId?: string;
  backend?: string;
  model?: string | null;
  effort?: string | null;
  preset?: string;
  background?: boolean;
  isolatedContext?: boolean;
  forkPoint?: ForkPoint;
  by?: string;
};

/** The single place that defines a conversation's initial state. */
export function newConversationRecord(
  fields: NewConversation,
): ConversationRecord {
  const {
    backend,
    model,
    effort,
    preset,
    background,
    isolatedContext,
    forkPoint,
    by,
    ...rest
  } = fields;
  return {
    visibility: "private",
    archived: false,
    pinned: false,
    lastSeq: 0,
    read: 0,
    preview: "",
    activity: Date.now(),
    historyRevision: 0,
    agentRevision: 0,
    ...rest,
    ...(backend ? { backend } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(preset ? { preset } : {}),
    ...(background ? { background: true } : {}),
    ...(isolatedContext ? { isolatedContext: true } : {}),
    ...(forkPoint ? { forkPoint } : {}),
    ...(by ? { by } : {}),
  };
}
