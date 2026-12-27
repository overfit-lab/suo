import { TaskLimit } from "../autonomy/limits.ts";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  createAssistantMessageEventStream,
  type Models,
} from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from "@earendil-works/pi-durable/codemode";
import { unknown } from "@earendil-works/pi-schema";
import {
  CompactionEntry,
  Harness,
  MemoryStorage,
  createRegistry,
  defineExtension,
  defineTool,
  type Storage,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ensure } from "../storage/index.ts";
import { webPolicy } from "../shared/net.ts";
import { renderTurn, systemPrompt } from "./prompt.ts";
import { replay, assistantText } from "./transcript.ts";
import { waitForPiInputs } from "./piSteering.ts";
import { replyOutput } from "./replyOutput.ts";
import {
  classifySessionResumeError,
  SessionIncompatibleError,
} from "./session.ts";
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
  req: Pick<Request, "signal" | "budget">,
  delta: Request["delta"],
) {
  const wrapped: Models = Object.create(models);
  let failure: unknown;
  let summarized = false;
  wrapped.streamSimple = (model, input, options) => {
    const stream = createAssistantMessageEventStream();
    const generate = async () => {
      const messages = input.messages;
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
        { ...input, messages: prompt },
        { ...options, apiKey },
      );
      let streamed = false;
      for await (const event of events) {
        if (event.type === "text_delta" && event.delta) {
          delta(event.delta, !streamed);
          streamed = true;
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
          failure = new Error(
            event.error.errorMessage || "Model service error",
          );
        stream.push(event);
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
    if (answer.stopReason === "stop") summarized = true;
    return answer;
  };
  return {
    models: wrapped,
    error: () => failure,
    summarized: () => summarized,
  };
}

export async function compactPi(
  runtime: Runtimes,
  backend: string,
  directory: string,
  sessionId: string,
  req: Pick<Request, "signal" | "budget"> & { instructions?: string },
) {
  const { models, name } = runtime.piModel(backend);
  const key = runtime.key(name);
  ensure(key, "Configure the model API key in settings");
  const path = join(directory, "pi.sqlite");
  ensure(existsSync(path), "会话已变化，请继续对话后再试", 409);
  const client = provider(models, key, req, () => {});
  const storage = await openNodeSqliteStorage(path);
  let harness: Harness | undefined;
  try {
    harness = await Harness.open(
      storage,
      { models: client.models, registry: createRegistry() },
      context,
    );
    const root = await harness.root(context);
    ensure(String(root.id) === sessionId, "会话已变化，请继续对话后再试", 409);
    const stop = () => {
      void root.abort(context).catch(() => {});
    };
    req.signal.throwIfAborted();
    req.signal.addEventListener("abort", stop, { once: true });
    try {
      const task = await root.compact(req.instructions, context);
      const { outcome } = (await harness.waitForTask(task, context)).state;
      req.signal.throwIfAborted();
      ensure(outcome.status === "completed", "上下文压缩失败，请稍后再试");
      if (outcome.result.submissionId === undefined) return false;
      const submission = await harness.submission(
        outcome.result.submissionId,
        context,
      );
      const result = await submission?.wait(context);
      req.signal.throwIfAborted();
      ensure(result?.status === "done", "上下文压缩失败，请稍后再试");
      req.budget?.compact();
      return true;
    } finally {
      req.signal.removeEventListener("abort", stop);
    }
  } finally {
    if (harness) await harness.close(context);
    else await storage.close(context);
  }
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
            ensure(
              active,
              "This tool is currently unavailable; use the latest available tools list",
              403,
            );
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
                structuredOutput: { ...data },
                control: { addTools: listed().map((item) => item.name) },
              };
            }
            const json = JSON.stringify(data) ?? "null";
            const diagnostics: Array<{
              severity: "info" | "warn";
              code: string;
              message: string;
            }> = [];
            if (data && typeof data === "object" && !Array.isArray(data)) {
              const record = data as Record<string, unknown>;
              if (typeof record.note === "string" && record.note)
                diagnostics.push({
                  severity: "info",
                  code: "note",
                  message: record.note,
                });
              if (
                typeof record.fullOutputPath === "string" &&
                record.fullOutputPath
              )
                diagnostics.push({
                  severity: "info",
                  code: "full_output",
                  message: `Full output: ${record.fullOutputPath}`,
                });
              if (Array.isArray(record.warnings)) {
                for (const warning of record.warnings)
                  if (typeof warning === "string" && warning)
                    diagnostics.push({
                      severity: "warn",
                      code: "warning",
                      message: warning,
                    });
              }
            }
            return {
              output: [{ type: "text", text: json }],
              structuredOutput: JSON.parse(json),
              ...(diagnostics.length ? { diagnostics } : {}),
              control: { addTools: listed().map((item) => item.name) },
            };
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "Operation failed";
            return {
              isError: true,
              output: [{ type: "text", text: message }],
              diagnostics: [{ severity: "error", code: "tool_error", message }],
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

function lastCompactionId(entries: readonly { id: unknown; kind: string }[]) {
  for (let i = entries.length - 1; i >= 0; i--)
    if (entries[i].kind === CompactionEntry.kind) return entries[i].id;
  return undefined;
}

export async function runPi(runtime: Runtimes, req: Request) {
  const { models, model, name, levels } = runtime.piModel(req.backend);
  const thinkingLevel = levels.find((level) => level === req.selection?.effort);
  ensure(
    !req.selection?.effort || thinkingLevel,
    levels.length
      ? `The current model does not support reasoning effort "${req.selection?.effort}"; supported levels: ${levels.join(", ")}`
      : "The current model does not support reasoning effort",
  );
  const key = runtime.key(name);
  ensure(key, "Configure the model API key in settings");
  const output = replyOutput(req.delta);
  const tools = toolsFor(req);
  const binding = req.session;
  const path = binding && join(binding.directory, "pi.sqlite");
  if (binding) mkdirSync(binding.directory, { recursive: true, mode: 0o700 });
  const web = webPolicy(
    runtime.store?.prefs() ?? {},
    req.backend,
    req.allowWeb,
  );
  const open = async (resume: boolean) => {
    const data = resume && binding ? binding.delta : req.context;
    const current = renderTurn(data, req.input, model.contextWindow);
    const client = provider(models, key, req, output.append);
    let storage: Storage | undefined;
    let harness: Harness | undefined;
    try {
      storage = path ? await openNodeSqliteStorage(path) : new MemoryStorage();
      harness = await Harness.open(
        storage,
        {
          models: client.models,
          registry: tools.registry,
          settings: { toolExecution: "sequential", afterFailedRun: "withdraw" },
        },
        context,
      );
      const root = await harness.root(context);
      const prior = resume ? await root.context(context) : undefined;
      if (prior) {
        if (binding?.previous !== String(root.id) || !prior.entries.length)
          throw new SessionIncompatibleError();
      }
      return {
        root,
        harness,
        client,
        current,
        data,
        priorCompactionId: prior ? lastCompactionId(prior.entries) : undefined,
      };
    } catch (error) {
      if (harness) await harness.close(context);
      else if (storage) await storage.close(context);
      throw error;
    }
  };
  const opened = await (async () => {
    if (!(path && binding?.previous && existsSync(path))) return open(false);
    try {
      return await open(true);
    } catch (error) {
      const failure = classifySessionResumeError(error, req.signal);
      if (failure === "aborted") throw req.signal.reason ?? error;
      if (failure === "transient") throw error;
      for (const suffix of ["", "-shm", "-wal", "-journal"])
        rmSync(path + suffix, { force: true });
      return open(false);
    }
  })();
  const { root, harness, client, current, data } = opened;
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
    if (binding?.dispatching) binding.opened(String(root.id));
    const history = replay(data, model);
    for (const entry of history)
      await root.submit(
        { type: "write", entry: { kind: "suo.history", model: [entry] } },
        context,
      );
    req.signal.throwIfAborted();
    binding?.dispatching?.();
    const submission = await root.submit(
      {
        type: "input",
        content: current,
        requestId:
          binding?.dispatching && !req.context.previousGoal
            ? req.runId
            : undefined,
      },
      context,
    );
    binding?.accepted?.();
    const stop = () => {
      void root.abort(context).catch(() => {});
    };
    req.signal.addEventListener("abort", stop, { once: true });
    if (req.signal.aborted) stop();
    try {
      const result = await waitForPiInputs(
        harness,
        root,
        submission,
        req.onSteer,
      );
      req.signal.throwIfAborted();
      if (result.status !== "done") {
        const error = client.error() ?? new Error(result.reason);
        if (binding && error instanceof TaskLimit)
          binding.opened(String(root.id));
        throw error;
      }
      if (client.summarized()) {
        const { entries } = await root.context(context);
        const latest = lastCompactionId(entries);
        if (latest !== undefined && latest !== opened.priorCompactionId) {
          req.budget?.compact();
          binding?.compacted?.();
        }
      }
      ensure(output.text, "Model returned no text");
      if (binding && !binding.dispatching) binding.opened(String(root.id));
      return output.text;
    } finally {
      req.signal.removeEventListener("abort", stop);
    }
  } finally {
    if (req.signal.reason instanceof TaskLimit)
      binding?.opened(String(root.id));
    await harness.close(context);
    await tools.close();
  }
}
