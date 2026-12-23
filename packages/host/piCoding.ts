import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import { OutputBuffer } from "@earendil-works/chord/output";
import {
  type ToolDiagnostic,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import {
  createBashTool,
  createPowerShellTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";
import { Problem } from "../storage/index.ts";

const DEFAULT_MAX_LINES = 2000;
const DEFAULT_MAX_BYTES = 50 * 1024;

type ShellStructuredOutput = {
  output: string;
  truncated: boolean;
  fullOutputPath?: string;
  exitCode: number;
};

let readToolPromise: Promise<ReturnType<typeof createReadTool>> | undefined;
function getReadTool() {
  readToolPromise ??= createNodePhotonImages({ idleMs: 5000 }).then(
    (images) => createReadTool({ images }),
    () => createReadTool(),
  );
  return readToolPromise;
}

const writeTool = createWriteTool();
const editTool = createEditTool();
const shells = { bash: createBashTool(), powershell: createPowerShellTool() };

export type PiToolRun = {
  result: ToolExecutionResult;
  diagnostics: ToolDiagnostic[];
  output: { text: string; droppedBytes: number; droppedLines: number };
};

export async function runPiTool(
  tool: ToolRegistration<any, any>,
  args: unknown,
  env: ExecutionEnv,
  signal: AbortSignal,
  onOutput?: (chunk: string | Uint8Array) => void,
): Promise<PiToolRun> {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const buffer = new OutputBuffer({
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
    retain: tool.outputLimits?.retain ?? "head",
  });
  const diagnostics: ToolDiagnostic[] = [];
  const api = {
    env,
    agent: async () => ({ model: undefined }),
    models: { getModel: () => undefined },
    output: (chunk: string | Uint8Array, skipped?: any) => {
      onOutput?.(chunk);
      buffer.push(chunk, skipped);
    },
    outputWindow: undefined,
    retainedOutput: () => {
      const snap = buffer.snapshot();
      return {
        text: snap.text,
        truncated: snap.droppedBytes > 0 || snap.droppedLines > 0,
      };
    },
    diagnostic: (diagnostic: ToolDiagnostic) => {
      diagnostics.push(diagnostic);
    },
    now: () => Date.now(),
  } as unknown as ToolExecutionApi;

  const prepared = tool.prepareArguments ? tool.prepareArguments(args) : args;
  const result = await tool.execute(prepared, api, context);
  buffer.end();
  const output = buffer.snapshot();
  if (result.kind === "sleep" || result.kind === "wait") {
    throw new Problem(`Tool ${tool.name} unexpectedly requested suspension`);
  }
  if (result.diagnostics?.length) diagnostics.push(...result.diagnostics);
  return { result, diagnostics, output };
}

function diagnosticNote(diagnostics: ToolDiagnostic[]) {
  const text = diagnostics
    .map((d) => d.message)
    .filter(Boolean)
    .join("\n");
  return text || undefined;
}

export async function runPiRead(
  args: { path: string; offset?: number; limit?: number },
  env: ExecutionEnv,
  signal: AbortSignal,
) {
  const tool = await getReadTool();
  const { result, diagnostics } = await runPiTool(tool, args, env, signal);
  const note = diagnosticNote(diagnostics);
  if (result.isError) {
    throw new Problem(note || "Failed to read file");
  }
  const structured = result.structuredOutput;
  if (
    structured &&
    typeof structured === "object" &&
    !Array.isArray(structured) &&
    structured.type === "image" &&
    typeof structured.data === "string" &&
    typeof structured.mimeType === "string"
  ) {
    return {
      type: "image" as const,
      data: structured.data,
      mimeType: structured.mimeType,
      ...(note ? { note } : {}),
    };
  }
  const text = typeof structured === "string" ? structured : "";
  if (text.includes("\0")) {
    throw new Problem("Binary files are not supported");
  }
  const match = note?.match(/Use offset=(\d+) to continue\./);
  const nextOffset = match ? Number(match[1]) : null;
  return {
    text,
    nextOffset,
    ...(note ? { note } : {}),
  };
}

export async function runPiWrite(
  args: { path: string; content: string },
  env: ExecutionEnv,
  signal: AbortSignal,
) {
  await runPiTool(writeTool, args, env, signal);
  return {
    ok: true as const,
    path: args.path,
    bytes: Buffer.byteLength(args.content),
  };
}

export async function runPiEdit(
  args: { path: string; edits: { oldText: string; newText: string }[] },
  env: ExecutionEnv,
  signal: AbortSignal,
) {
  const { result } = await runPiTool(editTool, args, env, signal);
  const details = result.details as
    | { diff?: string; firstChangedLine?: number }
    | undefined;
  return {
    ok: true as const,
    path: args.path,
    ...(details?.diff !== undefined ? { diff: details.diff } : {}),
    ...(details?.firstChangedLine !== undefined
      ? { firstChangedLine: details.firstChangedLine }
      : {}),
  };
}

export async function runPiShell(
  shell: keyof typeof shells,
  args: { command: string; timeout?: number },
  env: ExecutionEnv,
  signal: AbortSignal,
  onOutput?: (chunk: string | Uint8Array) => void,
) {
  const { result } = await runPiTool(shells[shell], args, env, signal, onOutput);
  const data = result.structuredOutput as ShellStructuredOutput | undefined;
  const exitCode = data?.exitCode ?? (result.isError ? 1 : 0);
  return {
    status: exitCode === 0 ? ("completed" as const) : ("failed" as const),
    exitCode,
    output: data?.output ?? "",
    truncated: data?.truncated ?? false,
    ...(data?.fullOutputPath ? { fullOutputPath: data.fullOutputPath } : {}),
  };
}
