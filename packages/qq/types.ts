import type { Credentials } from "../storage/credentials.ts";
import type { Store } from "../storage/index.ts";

export interface QqHost {
  s: Store;
  runtime: { credentials: Credentials };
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

/** A C2C message received from a QQ user identified by openid. */
export interface QqIncoming {
  openid: string;
  msgId: string;
  text: string;
  receivedAt: number;
  refMsgIdx?: string;
}

/** Outgoing message format. Markdown falls back to a text message when rejected. */
export type QqFormat = "text" | "markdown";

/** A passive C2C reply addressed to a QQ user openid. */
export interface QqOutgoing {
  openid: string;
  text: string;
  format?: QqFormat;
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
