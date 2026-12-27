import { randomBytes, randomUUID } from "node:crypto";

export const WEIXIN_API_BASE = "https://ilinkai.weixin.qq.com";
export const WEIXIN_CDN_BASE = "https://novac2c.cdn.weixin.qq.com/c2c";
export const BASE_INFO = { channel_version: "0.1.0" };

export const MSG_TYPE_USER = 1;
export const MSG_TYPE_BOT = 2;
export const ITEM_TYPE_TEXT = 1;
export const ITEM_TYPE_IMAGE = 2;
export const ITEM_TYPE_VOICE = 3;
export const ITEM_TYPE_FILE = 4;
export const ITEM_TYPE_VIDEO = 5;

export const STALE_TOKEN_ERRCODE = -14;
export const QR_FETCH_TIMEOUT_MS = 15_000;
export const QR_STATUS_TIMEOUT_MS = 45_000;
export const UPDATES_TIMEOUT_MS = 50_000;
export const SEND_TIMEOUT_MS = 20_000;

export const WEIXIN_EXPIRED_HINT =
  "微信会话已过期，请先给机器人发一条消息以恢复回复。";

export interface WeixinCredentials {
  botToken: string;
  baseUrl: string;
  botId: string;
  userId: string;
}

export interface QrCodeResponse {
  ret: number;
  qrcode: string;
  qrcode_img_content: string;
}

export interface QrStatusResponse {
  errcode?: number;
  errmsg?: string;
  status: "wait" | "scaned" | "confirmed" | "expired" | string;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
}

export interface CdnMedia {
  encrypt_query_param?: string;
  aes_key?: string;
  full_url?: string;
}

export interface WeixinRefMessage {
  message_item?: WeixinMessageItem;
  title?: string;
  [key: string]: unknown;
}

export interface WeixinMessageItem {
  type: number;
  text_item?: { text?: string };
  image_item?: { media?: CdnMedia; aeskey?: string };
  voice_item?: { media?: CdnMedia; text?: string };
  file_item?: { media?: CdnMedia; file_name?: string; len?: string };
  video_item?: { media?: CdnMedia };
  ref_msg?: WeixinRefMessage;
  file_name?: string;
  file_size?: number;
}

export interface WeixinMessage {
  seq?: number;
  message_id?: string;
  message_type?: number;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  item_list?: WeixinMessageItem[];
  context_token?: string;
  [key: string]: unknown;
}

export interface GetUpdatesResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  get_updates_buf?: string;
  sync_buf?: string;
  msgs?: WeixinMessage[];
}

export interface UploadUrlResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  upload_full_url?: string;
  upload_param?: string;
}

const ID_FIELDS = [
  "svrid",
  "svr_id",
  "server_id",
  "msg_id",
  "msgid",
  "message_id",
  "new_msg_id",
  "client_id",
] as const;

const LOSSLESS_FIELDS = ID_FIELDS.filter((f) => f !== "client_id").join("|");
const LOSSLESS_RE = new RegExp(
  `"(${LOSSLESS_FIELDS})"(\\s*:\\s*)(-?\\d+)(?=\\s*[,}\\]])`,
  "g",
);

/**
 * Lossless JSON.parse for iLink responses: preserves uint64 message IDs
 * as exact strings so quote-reply lookups never lose precision past 2^53.
 */
export function parseWeixinJson(text: string): unknown {
  return JSON.parse(
    text.replace(
      LOSSLESS_RE,
      (_match, key: string, sep: string, num: string) =>
        `"${key}"${sep}"${num}"`,
    ),
  );
}

/** Collects every non-zero message ID carried by an iLink message or ref object. */
export function extractWeixinIds(
  obj: Record<string, unknown> | null | undefined,
): string[] {
  if (!obj || typeof obj !== "object") return [];
  const ids: string[] = [];
  for (const field of ID_FIELDS) {
    const val = obj[field];
    if (
      (typeof val === "string" && val.trim() && val !== "0") ||
      (typeof val === "number" && val !== 0) ||
      typeof val === "bigint"
    ) {
      ids.push(String(val).trim());
    }
  }
  return ids;
}

export function randomWechatUin(): string {
  const n = randomBytes(4).readUInt32LE(0);
  return Buffer.from(String(n), "utf8").toString("base64");
}

export function weixinStaleContext(resp: unknown): boolean {
  if (!resp || typeof resp !== "object") return false;
  const r = resp as Record<string, unknown>;
  return r.ret === -2 || r.ret === -14 || r.errcode === -14;
}

export function weixinSendError(resp: unknown): string | null {
  if (!resp || typeof resp !== "object") return null;
  const r = resp as Record<string, unknown>;
  const ret = typeof r.ret === "number" ? r.ret : 0;
  const errcode = typeof r.errcode === "number" ? r.errcode : 0;
  if (ret === 0 && errcode === 0) return null;
  return `sendmessage failed: ret=${ret} errcode=${errcode}${r.errmsg ? ` ${String(r.errmsg)}` : ""}`;
}

function combineSignals(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function ilinkGet<T>(
  url: string,
  options: {
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    timeoutMs: number;
  },
): Promise<T> {
  const fetcher = options.fetchImpl ?? fetch;
  const res = await fetcher(url, {
    method: "GET",
    headers: { "X-WECHAT-UIN": randomWechatUin(), ...options.headers },
    signal: combineSignals(options.signal, options.timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return parseWeixinJson(text) as T;
}

async function ilinkPost<T>(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  endpoint: string,
  body: unknown,
  options: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs: number;
  },
): Promise<T> {
  const fetcher = options.fetchImpl ?? fetch;
  const base = (creds.baseUrl || WEIXIN_API_BASE).replace(/\/+$/, "");
  const res = await fetcher(`${base}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.botToken}`,
      AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": randomWechatUin(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: combineSignals(options.signal, options.timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return parseWeixinJson(text) as T;
}

export async function fetchQrCode(
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<QrCodeResponse> {
  const resp = await ilinkGet<QrCodeResponse>(
    `${WEIXIN_API_BASE}/ilink/bot/get_bot_qrcode?bot_type=3`,
    { fetchImpl, signal, timeoutMs: QR_FETCH_TIMEOUT_MS },
  );
  if (resp.ret !== 0 || !resp.qrcode || !resp.qrcode_img_content) {
    throw new Error(`获取微信登录二维码失败 (ret=${resp.ret})`);
  }
  return resp;
}

export async function pollQrStatus(
  qrToken: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<QrStatusResponse> {
  try {
    return await ilinkGet<QrStatusResponse>(
      `${WEIXIN_API_BASE}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrToken)}`,
      {
        fetchImpl,
        headers: { "iLink-App-ClientVersion": "1" },
        signal,
        timeoutMs: QR_STATUS_TIMEOUT_MS,
      },
    );
  } catch (error) {
    if (
      !signal?.aborted &&
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError")
    ) {
      return { errcode: 0, errmsg: "", status: "wait" };
    }
    throw error;
  }
}

export function getUpdates(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  cursor: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<GetUpdatesResponse> {
  return ilinkPost<GetUpdatesResponse>(
    creds,
    "/ilink/bot/getupdates",
    { get_updates_buf: cursor, base_info: BASE_INFO },
    { fetchImpl, signal, timeoutMs: UPDATES_TIMEOUT_MS },
  );
}

export async function sendMessageItem(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  toUserId: string,
  contextToken: string,
  item: Record<string, unknown>,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<{ clientId: string; response: Record<string, unknown> }> {
  const clientId = randomUUID();
  const response = await ilinkPost<Record<string, unknown>>(
    creds,
    "/ilink/bot/sendmessage",
    {
      msg: {
        to_user_id: toUserId,
        from_user_id: "",
        client_id: clientId,
        message_type: MSG_TYPE_BOT,
        message_state: 2,
        context_token: contextToken,
        item_list: [item],
      },
      base_info: BASE_INFO,
    },
    { fetchImpl, signal, timeoutMs: SEND_TIMEOUT_MS },
  );
  return { clientId, response };
}

export function getUploadUrl(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  params: {
    filekey: string;
    mediaType: number;
    toUserId: string;
    rawsize: number;
    rawfilemd5: string;
    filesize: number;
    aeskeyHex: string;
  },
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<UploadUrlResponse> {
  return ilinkPost<UploadUrlResponse>(
    creds,
    "/ilink/bot/getuploadurl",
    {
      filekey: params.filekey,
      media_type: params.mediaType,
      to_user_id: params.toUserId,
      rawsize: params.rawsize,
      rawfilemd5: params.rawfilemd5,
      filesize: params.filesize,
      no_need_thumb: true,
      aeskey: params.aeskeyHex,
      base_info: BASE_INFO,
    },
    { fetchImpl, signal, timeoutMs: SEND_TIMEOUT_MS },
  );
}

export async function fetchTypingTicket(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  userId: string,
  contextToken: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!contextToken) return undefined;
  const cfg = await ilinkPost<{ typing_ticket?: string }>(
    creds,
    "/ilink/bot/getconfig",
    {
      ilink_user_id: userId,
      context_token: contextToken,
      base_info: BASE_INFO,
    },
    { fetchImpl, signal, timeoutMs: 8_000 },
  );
  return typeof cfg?.typing_ticket === "string" && cfg.typing_ticket
    ? cfg.typing_ticket
    : undefined;
}

export async function sendTypingStatus(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  userId: string,
  typingTicket: string,
  status: 1 | 2,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  if (!typingTicket) return;
  await ilinkPost(
    creds,
    "/ilink/bot/sendtyping",
    {
      ilink_user_id: userId,
      typing_ticket: typingTicket,
      status,
      base_info: BASE_INFO,
    },
    { fetchImpl, signal, timeoutMs: 8_000 },
  );
}
