import { ensure, digest } from "../storage/index.ts";
import { webPolicy } from "../shared/net.ts";
import type { AcpCatalog } from "./options.ts";
import { systemPrompt, externalTurn } from "./prompt.ts";
import { inferContextWindow } from "../context/usage.ts";
import { join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import type { Request, Runtimes, Reflection } from "./index.ts";
import { AcpSession, type AcpOpenOptions } from "./acpSession.ts";
import {
  adapterDescriptor,
  adapterDisabledTools,
  adapterEnvironment,
  adapterMeta,
  adapterPermission,
} from "./adapters.ts";

type CatalogProbe = Pick<Request, "runId" | "backend" | "signal"> & {
  catalog: true;
};

export function runAcp(runtime: Runtimes, req: CatalogProbe): Promise<AcpCatalog>;
export function runAcp(
  runtime: Runtimes,
  req: Request | Reflection,
): Promise<string>;
export async function runAcp(
  runtime: Runtimes,
  req: Request | Reflection | CatalogProbe,
): Promise<string | AcpCatalog> {
  const catalogProbe = "catalog" in req;
  const reflection = "instruction" in req;
  const conversation = "context" in req;
  const adapter = runtime.adapters[req.backend];
  ensure(
    Array.isArray(adapter) && adapter.length,
    "This device cannot find the selected assistant; choose another.",
  );
  const descriptor = adapterDescriptor(req.backend);
  const binding = conversation ? req.session : undefined;
  const workspace = conversation ? req.context.workspace : undefined;
  const remote = !!workspace?.ssh;
  const temporary = join(runtime.home, "runtime", req.runId);
  const stateDirectory = binding?.directory ?? temporary;
  if (binding) mkdirSync(binding.directory, { recursive: true, mode: 0o700 });
  const cwd =
    workspace && !remote ? resolve(workspace.directory) : stateDirectory;
  const web = webPolicy(
    runtime.store?.prefs() ?? {},
    req.backend,
    reflection ? false : catalogProbe ? undefined : req.allowWeb,
  );
  const setup = { web, remote };
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...adapterEnvironment(descriptor, setup),
  };
  const disabled = adapterDisabledTools(descriptor, setup);
  const meta = adapterMeta(descriptor, { ...setup, disabled });
  const system = reflection
    ? req.instruction
    : catalogProbe
      ? ""
      : systemPrompt(
          req.context,
          runtime.url ? req.tools : {},
          req.backend,
          web,
        ) +
        (remote
          ? "\nUse the provided Suo workspace tools for file and shell operations; native file and shell tools are unavailable."
          : "");
  const persistentKey = binding?.directory;
  const selection = "selection" in req ? req.selection : undefined;
  const resumeKey = digest([
    req.backend,
    adapter,
    cwd,
    remote,
    disabled,
    runtime.url,
    system,
  ]);
  const fingerprint = digest([resumeKey, selection]);
  const resumeCompatible =
    !!binding?.previous &&
    (!binding.previousFingerprint || binding.previousFingerprint === resumeKey);
  const openOpts: AcpOpenOptions = {
    adapter,
    backend: req.backend,
    cwd,
    env,
    remote,
    disabled,
    meta,
    system,
    previous:
      descriptor.resume === false || !resumeCompatible
        ? undefined
        : binding?.previous,
    selection,
    permission: adapterPermission(descriptor),
    conversation,
    cleanupCwd: !binding,
    persistentKey,
    signal: req.signal,
  };
  if (catalogProbe) {
    const session = await AcpSession.open(
      runtime,
      openOpts,
      fingerprint,
      true,
      () => {},
    );
    try {
      return (
        session.probedCatalog ?? {
          model: session.initialControls.model,
          efforts: session.initialControls.effort
            ? {
                [session.initialControls.model?.currentValue ?? ""]:
                  session.initialControls.effort,
              }
            : {},
          updatedAt: Date.now(),
        }
      );
    } finally {
      session.close();
    }
  }
  const lease = await runtime.acp.acquire(
    openOpts,
    fingerprint,
    conversation ? req.tools : undefined,
  );
  const { session } = lease;
  try {
    const windowSize =
      inferContextWindow(selection?.model) ?? 200_000;
    const promptText = [
      !session.hasElevatedSystem && !session.isResumed && system,
      reflection
        ? req.input
        : externalTurn(
            session.isResumed && binding ? binding.delta : req.context,
            req.input,
            windowSize,
          ),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (binding?.dispatching) {
      binding.opened(session.id, resumeKey);
      binding.dispatching();
    }
    const output = await session.prompt(promptText, {
      conversation,
      remote,
      signal: req.signal,
      tools: conversation ? req.tools : undefined,
      accepted: binding?.accepted,
      delta: conversation ? req.delta : undefined,
      progress: conversation ? req.progress : undefined,
      budget: "budget" in req ? req.budget : undefined,
      permission: conversation ? req.permission : undefined,
      onSteer: conversation ? req.onSteer : undefined,
    });
    if (!binding?.accepted) binding?.opened(session.id, resumeKey);
    return output;
  } finally {
    lease.release();
  }
}
