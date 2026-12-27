import { z } from "zod";
import type { ChannelStatusBase } from "./channels.ts";

export type WeixinLoginState =
  | "idle"
  | "waiting"
  | "scanned"
  | "confirmed"
  | "expired"
  | "error";

export interface WeixinLoginStatus {
  state: WeixinLoginState;
  qrDataUrl?: string;
  qrUrl?: string;
  error?: string;
}

export interface WeixinChannelStatus extends ChannelStatusBase {
  botId?: string;
  userId?: string;
  baseUrl?: string;
  tokenStale?: boolean;
  login: WeixinLoginStatus;
}

export const weixinConfigInput = z
  .object({
    enabled: z.boolean().optional(),
  })
  .strict();
