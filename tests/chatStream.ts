import { uid } from "../packages/storage/index.ts";
const model = "deepseek-v4.1-flash";
export const backend = `pi/opencode-go/${model}`;
type Call = { name: string; args?: object };
export function reply(content: string | Call[], tokens = 100, preface?: string) {
  const delta =
    typeof content === "string"
      ? { content }
      : {
          content: preface,
          tool_calls: content.map(({ name, args }, index) => ({
            index,
            id: uid("call"),
            type: "function",
            function: { name, arguments: JSON.stringify(args ?? {}) },
          })),
        };
  const chunk = {
    id: uid(),
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", ...delta },
        finish_reason: typeof content === "string" ? "stop" : "tool_calls",
      },
    ],
    usage: {
      prompt_tokens: tokens,
      prompt_tokens_details: { cached_tokens: tokens - 10 },
      completion_tokens: 10,
      total_tokens: tokens + 10,
    },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}
export function failure(
  message = "This model's maximum context length is 32768 tokens. However, you requested 54000 tokens.",
) {
  return Response.json(
    { error: { message, type: "invalid_request_error" } },
    { status: 400 },
  );
}
export type Payload = {
  model: string;
  messages: {
    role: string;
    content: string;
    tool_call_id?: string;
    tool_calls?: { id: string }[];
  }[];
  tools?: { function: { name: string } }[];
};
