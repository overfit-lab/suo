export interface ServerEvent {
  id?: number;
  at?: number;
  type: string;
  conversationId?: string;
  ref?: string;
}

export const replySeparator = "\n\n";

export const silentReplyToken = "SILENT_OK";

export function isSilentReply(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed === silentReplyToken ||
    trimmed === `${silentReplyToken}.` ||
    trimmed === `${silentReplyToken}。`
  );
}

export interface ReplyPart {
  offset: number;
  afterSeq: number;
  created: number;
}

export interface DeltaEvent {
  conversationId: string;
  id: string;
  offset: number;
  delta: string;
  part?: ReplyPart;
}

export interface EventStreamChunk {
  kind: "changes" | "delta" | "heartbeat" | "ready";
  data?: ServerEvent | DeltaEvent;
}
