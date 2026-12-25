import type { FastifyInstance } from "fastify";
import type { ServerResponse } from "node:http";
import type { Suo } from "../../packages/core/index.ts";
import type { DeltaEvent, ServerEvent } from "../../packages/contracts/events.ts";
import { eventsSince } from "../../packages/storage/events.ts";
import { authorize } from "./http.ts";

function safeWrite(raw: ServerResponse, chunk: string, onDead: () => void): void {
  if (raw.writableEnded || raw.destroyed) {
    onDead();
    return;
  }
  try {
    raw.write(chunk);
  } catch {
    onDead();
  }
}

function writeEvent(
  raw: ServerResponse,
  event: string,
  data: ServerEvent | DeltaEvent | Record<string, unknown>,
  onDead: () => void,
  id?: number,
) {
  safeWrite(
    raw,
    `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
    onDead,
  );
}

export function registerEventStream(
  app: FastifyInstance,
  prefix: string,
  core: Suo,
  cliToken: string,
) {
  app.get(prefix + "/events", async (req, reply) => {
    authorize(req, cliToken, "local");
    const headers: Record<string, string | number | string[]> = {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    };
    for (const [key, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined && !(key in headers)) {
        headers[key] = value as string | number | string[];
      }
    }
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, headers);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      core.s.events.off("event", send);
      core.s.events.off("delta", delta);
    };
    const send = (row: ServerEvent) =>
      writeEvent(raw, "changes", row, close, row.id);
    const delta = (row: DeltaEvent) =>
      writeEvent(raw, "delta", row, close);
    const timer = setInterval(
      () => safeWrite(raw, ": heartbeat\n\n", close),
      15_000,
    );
    const query = (req.query as Record<string, unknown>) ?? {};
    const last = Number(
      req.headers["last-event-id"] ?? query.cursor ?? 0,
    );
    const events = eventsSince(core.s, Number.isFinite(last) ? last : 0);
    if (events.length > 200 || !Number.isFinite(last) || last <= 0)
      send({
        id: core.s.cursor(),
        type: "refresh",
        conversationId: "",
        ref: "",
      });
    else {
      for (const event of events) send(event);
      safeWrite(raw, ": ready\n\n", close);
    }
    core.s.events.on("event", send);
    core.s.events.on("delta", delta);
    raw.on("close", close);
    raw.on("error", close);
  });
}
