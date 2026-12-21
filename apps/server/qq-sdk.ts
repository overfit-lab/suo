import type {
  QqIncoming,
  QqStoredConfig,
  QqTransport,
  QqTransportHandlers,
} from "./qq-types.ts";
import { qqApiBase, QqRestClient } from "./qq-rest.ts";

/** 群与单聊事件共用权限位；群消息在进入处理前会被无条件丢弃。 */
const QQ_INTENTS = 1 << 25;

type SdkSender = Pick<QqTransport, "send">;

interface SdkTransportDeps {
  load?: () => Promise<any>;
  rest?: SdkSender;
}

interface SdkBot {
  on(event: string, handler: (...args: any[]) => void): unknown;
  start(): Promise<void>;
  stop(): void | Promise<void>;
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
  if (!text) return null;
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
      return rest.send(message);
    },
  };
}
