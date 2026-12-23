import { createInterface } from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const send = (data) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...data }) + "\n");
const methods = [];
let sessionId;
let pendingPrompt;
function chunk(text, messageId) {
  send({
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId,
        content: { type: "text", text },
      },
    },
  });
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  methods.push(method);
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
        },
      },
    });
  } else if (method === "session/new") {
    sessionId = randomUUID();
    writeFileSync("handle", sessionId);
    send({ id, result: { sessionId } });
  } else if (method === "session/load" || method === "session/resume") {
    sessionId = readFileSync("handle", "utf8");
    if (
      params.sessionId !== sessionId ||
      process.argv[2] === "expired" ||
      (method === "session/resume" && process.argv[2] === "load")
    ) {
      send({ id, error: { code: -32000, message: "expired" } });
      continue;
    }
    if (method === "session/load") chunk("旧回复回放");
    send({ id, result: {} });
  } else if (method === "session/cancel") {
    if (pendingPrompt !== undefined) {
      const done = pendingPrompt;
      pendingPrompt = undefined;
      send({ id: done, result: { stopReason: "cancelled" } });
    }
  } else if (method === "session/prompt") {
    const prompt = params.prompt[0].text;
    if (prompt.includes("已接收无正文")) {
      send({ id, result: { stopReason: "end_turn" } });
      continue;
    }
    if (prompt.includes("分段汇报")) {
      chunk("先查", "first");
      chunk("资料。\n\n保留段落。", "first");
      chunk("完成。", "second");
      send({ id, result: { stopReason: "end_turn" } });
      continue;
    }
    if (prompt.includes("等待插话")) {
      chunk("前半段");
      pendingPrompt = id;
      continue;
    }
    chunk(
      JSON.stringify({
        pid: process.pid,
        methods,
        sessionId,
        prompt,
        history: prompt.includes("Earlier conversation"),
        labels: prompt.match(/标签[甲乙丙丁]/gu),
      }),
    );
    send({ id, result: { stopReason: "end_turn" } });
  }
}
