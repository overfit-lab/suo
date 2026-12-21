import { ensure, digest } from "../storage/index.ts";
import { webPolicy } from "../tools/web.ts";
import type { Controls } from "./options.ts";
import { systemPrompt, externalTurn } from "./prompt.ts";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Request, Runtimes, Reflection } from "./index.ts";
import { AcpSession, type AcpOpenOptions } from "./acpSession.ts";

type Probe = Pick<Request, "runId" | "backend" | "signal" | "selection"> & {
  probe: true;
};

export function runAcp(runtime: Runtimes, req: Probe): Promise<Controls>;
export function runAcp(
  runtime: Runtimes,
  req: Request | Reflection,
): Promise<string>;
export async function runAcp(
  runtime: Runtimes,
  req: Request | Reflection | Probe,
): Promise<string | Controls> {
  const probe = "probe" in req;
  const reflection = "instruction" in req;
  const conversation = "context" in req;
  const adapter = runtime.adapters[req.backend];
  ensure(
    Array.isArray(adapter) && adapter.length,
    "This device cannot find the selected assistant; choose another.",
  );
  const binding = conversation ? req.session : undefined;
  const remote = conversation && !!req.context.workspace?.ssh;
  const temporary = join(runtime.home, "runtime", req.runId);
  const cwd = remote ? temporary : (binding?.directory ?? temporary);
  if (binding) mkdirSync(binding.directory, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = { ...process.env };
  const web = webPolicy(
    runtime.store?.prefs() ?? {},
    req.backend,
    reflection ? false : probe ? undefined : req.allowWeb,
  );
  if (req.backend === "codex" && web.search !== "native")
    env.CODEX_CONFIG = JSON.stringify({ web_search: "disabled" });
  const disabled = [
    ...(web.search === "native" ? [] : ["WebSearch"]),
    ...(web.browser === "native" ? [] : ["WebFetch"]),
    ...(remote || reflection
      ? [
          "Bash",
          "Edit",
          "Write",
          "MultiEdit",
          "NotebookEdit",
          "Read",
          "Glob",
          "Grep",
          "LS",
        ]
      : []),
  ];
  const system = reflection
    ? req.instruction
    : probe
      ? ""
      : systemPrompt(
          req.context,
          runtime.url ? req.tools : {},
          req.backend,
          web,
        );
  const persistentKey = binding && !remote ? binding.directory : undefined;
  const openOpts: AcpOpenOptions = {
    adapter,
    backend: req.backend,
    cwd,
    env,
    remote,
    disabled,
    system,
    previous: binding?.previous,
    selection: req.selection,
    conversation,
    cleanupCwd: !binding || remote,
    persistentKey,
    signal: req.signal,
  };
  const fingerprint = digest([
    req.backend,
    adapter,
    cwd,
    remote,
    disabled,
    req.selection,
    runtime.url,
  ]);
  if (probe) {
    const session = await AcpSession.open(
      runtime,
      openOpts,
      fingerprint,
      true,
      () => {},
    );
    try {
      return session.initialControls;
    } finally {
      session.close();
    }
  }
  const session = persistentKey
    ? await runtime.acp.acquire(
        openOpts,
        fingerprint,
        conversation ? req.tools : undefined,
      )
    : await AcpSession.open(
        runtime,
        openOpts,
        fingerprint,
        false,
        () => {},
        conversation ? req.tools : undefined,
      );
  try {
    const promptText = [
      !session.hasElevatedSystem && !session.isResumed && system,
      reflection
        ? req.input
        : externalTurn(
            session.isResumed && binding ? binding.delta : req.context,
            req.input,
          ),
    ]
      .filter(Boolean)
      .join("\n\n");
    const output = await session.prompt(promptText, {
      conversation,
      remote,
      signal: req.signal,
      tools: conversation ? req.tools : undefined,
      delta: conversation ? req.delta : undefined,
      progress: conversation ? req.progress : undefined,
      budget: "budget" in req ? req.budget : undefined,
      permission: conversation ? req.permission : undefined,
      onSteer: conversation ? req.onSteer : undefined,
    });
    binding?.opened(session.id);
    return output;
  } finally {
    if (!persistentKey) session.close();
  }
}
