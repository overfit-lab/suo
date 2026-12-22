import { TaskLimit } from "../tasks/limits.ts";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  createAssistantMessageEventStream,
  isContextOverflow,
  type Models,
} from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from "@earendil-works/pi-durable/codemode";
import { unknown } from "@earendil-works/pi-schema";
import { handoff, requestGuard } from "./window.ts";
import { summarizer } from "./summary.ts";
import {
  Harness,
  MemoryStorage,
  createRegistry,
  defineExtension,
  defineTool,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ensure } from "../storage/index.ts";
import { resultLimit } from "../tools/pages.ts";
import { webPolicy } from "../tools/web.ts";
import { renderTurn, systemPrompt } from "./prompt.ts";
import { replay, assistantText } from "./transcript.ts";
import type { Request, Runtimes } from "./index.ts";

function isImageOutput(value: unknown): value is {
  type: "image";
  data: string;
  mimeType: string;
  note?: string;
  workspaceGuide?: string;
} {
  if (!value || typeof value !== "object") return false;
  if (!("type" in value) || value.type !== "image") return false;
  if (!("data" in value) || typeof value.data !== "string") return false;
  return "mimeType" in value && typeof value.mimeType === "string";
}

function provider(
  models: Models,
  apiKey: string,
  req: Request,
  delta: (text: string) => void,
  guard: ReturnType<typeof requestGuard>,
) {
  const wrapped: Models = Object.create(models);
  let failure: unknown;
  wrapped.streamSimple = (model, input, options) => {
    const stream = createAssistantMessageEventStream();
    const generate = async () => {
      let overflow = false;
      while (true) {
        const messages = await guard.prepare(input.messages, overflow);
        req.signal.throwIfAborted();
        const calls = req.budget?.request();
        const prompt =
          calls === undefined
            ? messages
            : [
                ...messages,
                {
                  role: "system" as const,
                  content: `Model calls left: ${calls} (including this call). Use the final call to report your findings.`,
                  timestamp: Date.now(),
                },
              ];
        const events = models.streamSimple(
          model,
          { messages: prompt },
          { ...options, apiKey },
        );
        let streamed = false;
        overflow = false;
        for await (const event of events) {
          if (event.type === "text_delta") {
            streamed = true;
            delta(event.delta);
          }
          if (
            event.type === "error" &&
            !streamed &&
            isContextOverflow(event.error, model.contextWindow)
          ) {
            overflow = true;
            break;
          }
          if (event.type === "done") {
            const u = event.message.usage;
            req.budget?.record(u);
            req.budget?.recordContext(
              (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0),
              model.contextWindow,
            );
          }
          if (event.type === "error")
            failure = new Error(event.error.errorMessage || "Model service error");
          stream.push(event);
        }
        if (!overflow) return;
      }
    };
    void generate().catch((error) => {
      failure = error;
      stream.push({
        type: "error",
        reason: "error",
        error: {
          ...assistantText(model, ""),
          stopReason: "error",
          errorMessage: String(error),
        },
      });
    });
    return stream;
  };
  wrapped.completeSimple = async (model, input, options) => {
    req.budget?.request("summary");
    const answer = await models.completeSimple(model, input, {
      ...options,
      apiKey,
    });
    req.budget?.record(answer.usage);
    req.budget?.recordContext(
      (answer.usage.input || 0) +
        (answer.usage.cacheRead || 0) +
        (answer.usage.cacheWrite || 0),
      model.contextWindow,
    );
    if (answer.stopReason === "stop") req.budget?.compact(false);
    return answer;
  };
  return { models: wrapped, error: () => failure };
}

function toolsFor(req: Request) {
  const registry = createRegistry();
  const catalog = new Map<string, ToolRegistration>();
  const sync = () => {
    const added: ToolRegistration[] = [];
    for (const [name, tool] of Object.entries(req.tools)) {
      if (catalog.has(name)) continue;
      const registration = defineTool({
        name,
        description: tool.description,
        parameters: tool.parameters,
        structuredOutputSchema: unknown(),
        execute: async (args) => {
          try {
            const active = req.tools[name];
            ensure(active, "This tool is currently unavailable; use the latest available tools list", 403);
            const data = await active.call(args);
            sync();
            if (isImageOutput(data)) {
              const output: Array<
                | { type: "image"; data: string; mimeType: string }
                | { type: "text"; text: string }
              > = [
                {
                  type: "image",
                  data: data.data,
                  mimeType: data.mimeType,
                },
              ];
              const extra = [data.note, data.workspaceGuide]
                .filter(
                  (value): value is string =>
                    typeof value === "string" && value.length > 0,
                )
                .join("\n\n");
              if (extra) output.push({ type: "text", text: extra });
              return {
                output,
                structuredOutput: JSON.parse(JSON.stringify(data)),
                control: { addTools: listed().map((item) => item.name) },
              };
            }
            const json = JSON.stringify(data) ?? "null";
            const text =
              json.length <= resultLimit
                ? json
                : JSON.stringify({
                    truncated: true,
                    preview: json.slice(0, 12000),
                    hint: "Result truncated; narrow the query or filter the results in code",
                  });
            return {
              output: [{ type: "text", text }],
              structuredOutput: JSON.parse(json),
              control: { addTools: listed().map((item) => item.name) },
            };
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "Operation failed";
            return {
              isError: true,
              output: [{ type: "text", text: message }],
              diagnostics: [
                { severity: "error", code: "tool_error", message },
              ],
            };
          }
        },
      });
      catalog.set(name, registration);
      added.push(registration);
    }
    if (added.length)
      registry.install(
        defineExtension({ name: `suo-${catalog.size}`, tools: added }),
      );
  };
  let sandbox: CodemodeSandbox | undefined;
  let codemodeTool: ToolRegistration<any, any> | undefined;
  if (req.codemode !== false && Object.keys(req.tools).length > 0) {
    sandbox = new CodemodeSandbox();
    const codemodeExt = createCodemodeExtension({ sandbox, models: false });
    registry.install(codemodeExt);
    codemodeTool = codemodeExt.tools?.find(
      (tool) => tool.name === CODEMODE_TOOL_NAME,
    );
  }
  const listed = () => [
    ...[...catalog.values()].filter((tool) => req.tools[tool.name]?.listed),
    ...(codemodeTool ? [codemodeTool] : []),
  ];
  sync();
  return {
    registry,
    listed,
    close: async () => {
      await sandbox?.close();
    },
  };
}

export async function runPi(runtime: Runtimes, req: Request) {
  const { models, model, name, levels } = runtime.piModel(req.backend);
  const thinkingLevel = levels.find((level) => level === req.selection?.effort);
  ensure(!req.selection?.effort || thinkingLevel, "The current model does not support this reasoning effort");
  const key = runtime.key(name);
  ensure(key, "Configure the model API key in settings");
  let output = "";
  const delta = (text: string) => {
    output += text;
    req.delta(text);
  };
  const tools = toolsFor(req);
  const binding = req.session;
  const path = binding && join(binding.directory, "pi.sqlite");
  if (binding) mkdirSync(binding.directory, { recursive: true, mode: 0o700 });
  const write = summarizer(models, model, key, req.budget);
  const web = webPolicy(
    runtime.store?.prefs() ?? {},
    req.backend,
    req.allowWeb,
  );
  const open = async (resume: boolean) => {
    const data = await handoff(
      resume && binding ? binding.delta : req.context,
      req,
      model.contextWindow,
      write,
    );
    const current = renderTurn(data, req.input, model.contextWindow);
    const guard = requestGuard(req, current, model.contextWindow, write);
    const client = provider(models, key, req, delta, guard);
    const storage = path
      ? await openNodeSqliteStorage(path)
      : new MemoryStorage();
    let harness: Harness | undefined;
    try {
      harness = await Harness.open(
        storage,
        {
          models: client.models,
          registry: tools.registry,
          settings: { toolExecution: "sequential", retry: { enabled: false } },
        },
        context,
      );
      const root = await harness.root(context);
      if (resume)
        ensure(
          binding?.previous === String(root.id) &&
            (await root.context(context)).entries.length,
          "Chat history must be reloaded",
        );
      return { root, harness, guard, client, current, data };
    } catch (error) {
      guard.dispose();
      if (harness) await harness.close(context);
      else await storage.close(context);
      throw error;
    }
  };
  const { root, harness, guard, client, current, data } =
    path && binding?.previous && existsSync(path)
      ? await open(true).catch(() => {
          req.signal.throwIfAborted();
          for (const suffix of ["", "-shm", "-wal", "-journal"])
            rmSync(path + suffix, { force: true });
          return open(false);
        })
      : await open(false);
  const pending = new Set<Promise<void>>();
  try {
    await root.configure(
      {
        model: { provider: model.provider, modelId: model.id },
        thinkingLevel: thinkingLevel ?? null,
        instructions: systemPrompt(req.context, req.tools, req.backend, web),
        modelTools: tools.listed(),
      },
      context,
    );
    const history = replay(data, model);
    if (history.length)
      await root.submit(
        { type: "write", entry: { kind: "suo.history", model: history } },
        context,
      );
    req.signal.throwIfAborted();
    const submission = await root.submit(
      { type: "input", content: current },
      context,
    );
    const stop = () => {
      void root.abort(context).catch(() => {});
    };
    req.signal.addEventListener("abort", stop, { once: true });
    if (req.signal.aborted) stop();
    req.onSteer?.((text, consumed) => {
      const admitted = root
        .submit(
          {
            type: "input",
            content: text,
            whenBusy: "steer",
            whenIdle: "reject",
          },
          context,
        )
        .then(async (steer) => {
          const status = await steer.wait(context);
          if (status.status === "done") consumed();
        })
        .catch(() => {});
      pending.add(admitted);
    });
    try {
      const result = await submission.wait(context);
      await Promise.all(pending);
      req.signal.throwIfAborted();
      if (result.status !== "done") {
        const error = client.error() ?? new Error(result.reason);
        if (binding && error instanceof TaskLimit)
          binding.opened(String(root.id));
        throw error;
      }
      ensure(output, "Model returned no text");
      if (binding && req.context.source === "worker")
        binding.opened(String(root.id));
      else if (binding && result.type === "input") {
        const view = await root.context(context);
        const edits = view.entries
          .filter(
            (entry) =>
              entry.id >= result.entry &&
              entry.model?.some(
                (message) =>
                  message.role === "toolResult" ||
                  (message.role === "assistant" &&
                    message.content.some((block) => block.type === "toolCall")),
              ),
          )
          .map((entry) => ({ target: entry.id, action: "omit" as const }));
        if (edits.length) {
          await root.submit(
            {
              type: "write",
              entry: { kind: "suo.receipts", edits },
            },
            context,
          );
        }
        binding.opened(String(root.id));
      }
      return output;
    } finally {
      req.signal.removeEventListener("abort", stop);
    }
  } finally {
    if (req.signal.reason instanceof TaskLimit)
      binding?.opened(String(root.id));
    guard.dispose();
    await harness.close(context);
    await tools.close();
  }
}
