import type { Credentials } from "../storage/credentials.ts";
import type { Store } from "../storage/index.ts";

export interface QqHost {
  s: Store;
  runtime: { credentials: Credentials };
  conversations: {
    file(
      conversationId: string,
      name: string,
      bytes: Buffer,
      generated?: boolean,
    ): { id: string; title: string };
    path(id: string): string;
  };
  submit(
    conversationId: string,
    input: unknown,
    source: string,
    runId?: string,
  ): { messageId: string };
  decide(
    id: string,
    allow: boolean,
    hash: string,
    revision: number,
    options?: { scope?: "once" | "project" | "session" },
  ): Promise<unknown>;
}

export interface QqStoredConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  sandbox: boolean;
  allowedUsers: string[];
  allowedUsersSource: "local" | "environment" | "none";
  secretSource: "local" | "environment" | "none";
}

/** Inbound media attachment normalized from QQ SDK. */
export interface QqAttachment {
  url: string;
  contentType: string;
  filename: string;
  size?: number;
}

/** A C2C message received from a QQ user identified by openid. */
export interface QqIncoming {
  openid: string;
  msgId: string;
  text: string;
  attachments?: QqAttachment[];
  receivedAt: number;
  refMsgIdx?: string;
}

/** Outgoing message format. Markdown falls back to a text message when rejected. */
export type QqFormat = "text" | "markdown";

/** QQ Open Platform media file type: 1=image, 2=video, 3=voice, 4=file. */
export type QqMediaFileType = 1 | 2 | 3 | 4;

/** Local file to upload and send as a QQ rich media message (msg_type=7). */
export interface QqOutgoingMedia {
  fileType: QqMediaFileType;
  filePath: string;
  fileName: string;
}

/** A passive or active C2C message addressed to a QQ user openid. */
export interface QqOutgoing {
  openid: string;
  text: string;
  format?: QqFormat;
  media?: QqOutgoingMedia;
  msgId?: string;
  msgSeq: number;
  passive: boolean;
}

export type QqTransportStatus = "connected" | "disconnected" | "closed";

export interface QqTransportHandlers {
  message(message: QqIncoming): void;
  status?(status: QqTransportStatus, detail?: string): void;
  error?(error: unknown): void;
}

export interface QqTransport {
  start(handlers: QqTransportHandlers): Promise<void>;
  stop(): Promise<void>;
  send(message: QqOutgoing): Promise<string | void>;
}

export type QqTransportFactory = (config: QqStoredConfig) => QqTransport;
