import { ensure } from "../storage/index.ts";
import { resultLimit } from "../tools/pages.ts";
import { RunWindow } from "./window.ts";
import { systemPrompt } from "./prompt.ts";
import { summarizer } from "./summary.ts";
import type { Controls } from "./options.ts";
import type { Request, Runtimes } from "./index.ts";

/** 通过 Pi 运行直连模型请求，处理流式输出、转向与上下文整理。 */
export async function runPi(runtime: Runtimes, req: Request): Promise<string> {
  const { models, model, name, levels } = runtime.piModel(req.backend);
  const thinkingLevel = levels.find(
    (level) => level === req.selection?.effort,
  );
  ensure(!req.selection?.effort || thinkingLevel, "当前模型不支持该推理强度");
  const key = runtime.key(name);
  ensure(key, "请在设置中配置模型密钥");
  const { Agent } = await import("@earendil-works/pi-agent-core");

  let output = "";

  const catalog = () =>
    Object.entries(req.tools)
      .filter(([, tool]) => tool.listed)
      .map(([name, tool]) => ({
        name,
        label: name,
        description: tool.description,
        parameters: tool.parameters,
        execute: async (_id: string, args: unknown) => {
          const data = await tool.call(args);
          const json = JSON.stringify(data);
          return {
            content: [
              {
                type: "text" as const,
                text:
                  json.length <= resultLimit
                    ? json
                    : JSON.stringify({
                        truncated: true,
                        preview: json.slice(0, 12000),
                        hint: "按偏移分段读取或在程序内筛选结果",
                      }),
              },
            ],
            details: {},
          };
        },
      }));
  const window = new RunWindow(
    req,
    model,
    summarizer(models, model, key, req.budget),
  );
  let streamed = false;
  const agent = new Agent({
    initialState: {
      systemPrompt: systemPrompt(req),
      messages: window.history(),
      model,
      tools: catalog(),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    },
    prepareNextTurnWithContext: ({ context }) => {
      return { context: { ...context, tools: catalog() } };
    },
    prepareRequest: async ({ context }) => {
      const messages = await window.prepare(context.messages);
      req.signal.throwIfAborted();
      req.budget?.request();
      streamed = false;
      // The running loop and Agent.continue() must see the same transcript
      // and the same tools, including those discovered since the first call.
      if (messages !== context.messages) agent.state.messages = messages;
      agent.state.tools = context.tools ?? [];
      return {
        context: { ...context, messages },
        model: { ...model, contextWindow: window.size },
      };
    },
    getApiKey: () => key,
    streamFn: models.streamSimple.bind(models),
    toolExecution: "sequential",
    sessionId: req.runId,
  });
  const stop = () => agent.abort();
  req.signal.addEventListener("abort", stop, { once: true });
  const pending = new Map<object, () => void>();
  req.onSteer?.((text, consumed) => {
    const message = {
      role: "user" as const,
      content: text,
      timestamp: Date.now(),
    };
    pending.set(message, consumed);
    agent.steer(message);
  });
  agent.subscribe((event) => {
    if (event.type === "message_start") {
      pending.get(event.message)?.();
      pending.delete(event.message);
    }
    if (event.type === "message_end" && event.message.role === "assistant")
      req.budget?.record(event.message.usage);
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    ) {
      streamed ||= !!event.assistantMessageEvent.delta;
      output += event.assistantMessageEvent.delta;
      req.delta(event.assistantMessageEvent.delta);
    }
  });
  try {
    req.signal.throwIfAborted();
    await agent.prompt(window.current());
    while (!streamed && !req.signal.aborted) {
      const messages = await window.recover(agent.state.messages);
      if (!messages) break;
      req.signal.throwIfAborted();
      agent.state.messages = messages;
      await agent.continue();
    }
    req.signal.throwIfAborted();
    ensure(
      !agent.state.errorMessage,
      agent.state.errorMessage || "模型服务异常",
    );
    ensure(output, "模型没有返回文本");
    return output;
  } finally {
    window.dispose();
    req.signal.removeEventListener("abort", stop);
  }
}
