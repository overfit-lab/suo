import { stat } from "node:fs/promises";
import type {
  QqIncoming,
  QqOutgoing,
  QqStoredConfig,
  QqTransport,
  QqTransportHandlers,
} from "./types.ts";
import { qqApiBase, QqRestClient } from "./rest.ts";
import {
  normalizeSdkAttachments,
  qqMaxUploadBytes,
  sanitizeQqFileName,
} from "./media.ts";

/** 群与单聊事件共用权限位；群消息在进入处理前会被无条件丢弃。 */
const QQ_INTENTS = 1 << 25;

type SdkSender = Pick<QqTransport, "send"> & {
  sendMediaInfo?(message: QqOutgoing, fileInfo: string): Promise<string | void>;
};

interface SdkTransportDeps {
  load?: () => Promise<any>;
  rest?: SdkSender;
}

interface SdkBot {
  on(event: string, handler: (...args: any[]) => void): unknown;
  start(): Promise<void>;
  stop(): void | Promise<void>;
  uploadMedia?(opts: {
    target: { scope: "c2c"; targetId: string };
    fileType: number;
    localPath: string;
    fileName?: string;
    srvSendMsg?: boolean;
  }): Promise<{ file_info?: string }>;
}

function pickString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "string" && value) return value;
    if (typeof value === "number") return String(value);
  }
  return "";
}

function parseTime(value: unknown, fallback: number) {
  if (typeof value === "number" && Number.isFinite(value))
    return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/**
 * 只接受官方 SDK 归一化后的 C2C 单聊消息；群、频道和私信事件一律返回空。
 * C2C 发送者身份来自事件里的 author.user_openid（SDK 暴露为 author.id）。
 */
export function normalizeSdkMessage(
  message: any,
  now = Date.now(),
): QqIncoming | null {
  if (!message || typeof message !== "object") return null;
  if (message.kind !== "c2c") return null;
  if (message.replyTarget && message.replyTarget.scope !== "c2c") return null;
  const openid = pickString(
    message.author?.id,
    message.raw?.author?.user_openid,
  ).trim();
  if (!openid) return null;
  const text = pickString(message.content).trim();
  const attachments = normalizeSdkAttachments(
    message.attachments ?? message.raw?.attachments,
  );
  if (!text && !attachments.length) return null;
  const msgId = pickString(
    message.messageId,
    message.raw?.id,
    message.raw?.msg_id,
  );
  if (!msgId) return null;
  const target = message.replyTarget;
  if (target && (target.targetId !== openid || target.msgId !== msgId))
    return null;
  return {
    openid,
    msgId,
    text,
    ...(attachments.length ? { attachments } : {}),
    ...(message.refMsgIdx && { refMsgIdx: message.refMsgIdx }),
    receivedAt: parseTime(message.timestamp ?? message.raw?.timestamp, now),
  };
}

function resolveBotClass(module: any): new (options: any) => SdkBot {
  const scope =
    module?.default && typeof module.default === "object"
      ? { ...module, ...module.default }
      : module;
  if (typeof scope?.QQBot !== "function")
    throw new Error("QQ 官方 SDK 未导出 QQBot");
  return scope.QQBot;
}

export function createSdkTransport(
  config: QqStoredConfig,
  deps: SdkTransportDeps = {},
): QqTransport {
  const rest = deps.rest ?? new QqRestClient(config);
  const load =
    deps.load ??
    (() => import("@tencent-connect/qqbot-nodejs") as Promise<any>);
  let bot: SdkBot | undefined;
  let handlers: QqTransportHandlers | undefined;
  let stopped = true;
  let cancelReady: (() => void) | undefined;

  return {
    async start(nextHandlers) {
      handlers = nextHandlers;
      stopped = false;
      let module: any;
      try {
        module = await load();
      } catch (error) {
        throw new Error(
          "请安装官方 SDK @tencent-connect/qqbot-nodejs 后重试：" +
            (error instanceof Error ? error.message : String(error)),
        );
      }
      const QQBot = resolveBotClass(module);
      const current = new QQBot({
        appId: config.appId,
        appSecret: config.appSecret,
        baseUrl: qqApiBase(config.sandbox),
        intents: QQ_INTENTS,
        transport: "websocket",
      });
      bot = current;
      let settled = false;
      let resolveReady!: () => void;
      let rejectReady!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });
      const readyTimer = setTimeout(
        () => finish(new Error("QQ 网关连接超时")),
        30_000,
      );
      readyTimer.unref();
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        cancelReady = undefined;
        if (error === undefined) resolveReady();
        else rejectReady(error);
      };
      cancelReady = () => finish();
      current.on("message", (_ctx: unknown, message: unknown) => {
        if (stopped) return;
        try {
          const incoming = normalizeSdkMessage(message);
          if (incoming) handlers?.message(incoming);
        } catch (error) {
          handlers?.error?.(error);
        }
      });
      current.on("connection", (state: unknown) => {
        if (stopped) return;
        if (state === "connected") {
          finish();
          handlers?.status?.("connected");
        } else if (state === "disconnected") {
          if (!settled) finish(new Error("QQ 网关连接失败"));
          else handlers?.status?.("closed");
        }
      });
      current.on("ready", () => {
        if (stopped) return;
        finish();
        handlers?.status?.("connected");
      });
      current.on("error", (error: unknown) => {
        if (!stopped) handlers?.error?.(error);
      });
      Promise.resolve()
        .then(() => current.start())
        .then(() => {
          if (stopped) return;
          if (!settled) finish(new Error("QQ 网关未就绪即退出"));
          else handlers?.status?.("closed");
        })
        .catch((error: unknown) => {
          if (stopped) return;
          if (!settled) finish(error);
          else
            handlers?.status?.(
              "closed",
              error instanceof Error ? error.message : String(error),
            );
        });
      await ready;
    },
    async stop() {
      stopped = true;
      cancelReady?.();
      const current = bot;
      bot = undefined;
      handlers = undefined;
      if (!current) return;
      await current.stop();
    },
    async send(message) {
      if (message.media && bot?.uploadMedia && rest.sendMediaInfo) {
        const { media } = message;
        const maxBytes = qqMaxUploadBytes(media.fileType);
        const info = await stat(media.filePath);
        if (info.size > maxBytes)
          throw new Error(
            `发送附件超过 QQ 平台上限（${Math.round(maxBytes / (1024 * 1024))} MB）`,
          );
        const uploaded = await bot.uploadMedia({
          target: { scope: "c2c", targetId: message.openid },
          fileType: media.fileType,
          localPath: media.filePath,
          ...(media.fileType === 4
            ? { fileName: sanitizeQqFileName(media.fileName, "file") }
            : {}),
          srvSendMsg: false,
        });
        const fileInfo =
          typeof uploaded?.file_info === "string" ? uploaded.file_info : "";
        if (!fileInfo) throw new Error("QQ 媒体上传未返回 file_info");
        return rest.sendMediaInfo(message, fileInfo);
      }
      return rest.send(message);
    },
  };
}
