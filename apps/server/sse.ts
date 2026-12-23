import type { FastifyInstance } from "fastify";
import type { Suo } from "../../packages/core/index.ts";
import type { DeltaEvent, ServerEvent } from "../../packages/contracts/events.ts";
import { eventsSince } from "../../packages/storage/events.ts";
import { authorize } from "./http.ts";

function writeEvent(
  raw: { write(chunk: string): unknown },
  event: string,
  data: ServerEvent | DeltaEvent | Record<string, unknown>,
  id?: number,
) {
  raw.write(
    `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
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
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const query = (req.query as Record<string, unknown>) ?? {};
    const last = Number(
      req.headers["last-event-id"] ?? query.cursor ?? 0,
    );
    const events = eventsSince(core.s, Number.isFinite(last) ? last : 0);
    const send = (row: ServerEvent) => writeEvent(raw, "changes", row, row.id);
    const delta = (row: DeltaEvent) => writeEvent(raw, "delta", row);
    if (events.length > 200 || !Number.isFinite(last) || last <= 0)
      send({
        id: core.s.cursor(),
        type: "refresh",
        conversationId: "",
        ref: "",
      });
    else {
      for (const event of events) send(event);
      raw.write(": ready\n\n");
    }
    core.s.events.on("event", send);
    core.s.events.on("delta", delta);
    const timer = setInterval(() => raw.write(": heartbeat\n\n"), 15_000);
    const close = () => {
      clearInterval(timer);
      core.s.events.off("event", send);
      core.s.events.off("delta", delta);
    };
    raw.on("close", close);
    raw.on("error", close);
  });
}
