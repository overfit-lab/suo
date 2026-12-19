import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import type { Suo } from "../packages/core/index.ts";
import { QqChannel } from "../apps/server/qq-channel.ts";
import { saveQqConfig } from "../apps/server/qq-config.ts";
import type {
  QqIncoming,
  QqOutgoing,
  QqTransport,
  QqTransportHandlers,
} from "../apps/server/qq-types.ts";

export const silent = { info() {}, error() {} };

export class FakeTransport implements QqTransport {
  handlers?: QqTransportHandlers;
  sent: QqOutgoing[] = [];
  started = 0;
  stopped = 0;
  async start(handlers: QqTransportHandlers) {
    this.handlers = handlers;
    this.started++;
    handlers.status?.("connected");
  }
  async stop() {
    this.stopped++;
    this.handlers?.status?.("disconnected");
  }
  async send(message: QqOutgoing) {
    this.sent.push(message);
    return "quote-" + this.sent.length;
  }
  emit(message: QqIncoming) {
    this.handlers?.message(message);
  }
}

export async function until(check: () => boolean, timeout = 2000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail("timed out");
}

export function withEnv(ctx: TestContext, key: string, value?: string) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  ctx.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

export function configureCore(core: Suo, allowedUsers: string[]) {
  saveQqConfig(core.s, core.runtime.credentials, {
    enabled: true,
    appId: "10001",
    appSecret: "test-secret",
    sandbox: false,
    allowedUsers,
  });
}

export function enableQq(
  core: Suo,
  transport: QqTransport,
  options: {
    allowedUsers?: string[];
    now?: () => number;
    logger?: { info(message: string): void; error(message: string): void };
  } = {},
) {
  configureCore(core, options.allowedUsers ?? ["UserOpenid_A"]);
  return new QqChannel(core, {
    transportFactory: () => transport,
    now: options.now,
    sleep: async () => {},
    logger: options.logger ?? silent,
  });
}
