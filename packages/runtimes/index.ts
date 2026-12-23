import type { ProgressUpdate } from "./progress.ts";
import { capabilities } from "./capabilities.ts";
import {
  parseBackend,
  transportOf,
  type Transport,
} from "../contracts/models.ts";
import type { SessionBinding } from "./session.ts";
import { webPolicy } from "../tools/web.ts";
import { permissionControl } from "../contracts/permissions.ts";
import type { TurnContext } from "../context/assembly.ts";
import { Providers } from "./providers.ts";
import type { Store } from "../storage/index.ts";
import { type Controls, type Selection } from "./options.ts";
import { discoverAdapters } from "./discovery.ts";
import { ensure, uid } from "../storage/index.ts";
import type { Tools } from "../tools/index.ts";
import type { Budget } from "../core/budget.ts";
import { runPi } from "./pi.ts";
import { runAcp } from "./acp.ts";
import { AcpPool } from "./acpPool.ts";
import { contentText } from "@earendil-works/pi-ai";
export type Reflection = Pick<
  Request,
  "backend" | "runId" | "signal" | "input" | "selection"
> & {
  instruction: string;
  budget: Budget;
};
interface HarnessAdapter {
  window?: (backend: string) => number;
  scope: (backend: string) => unknown;
  options: (backend: string, model?: string) => Promise<Controls>;
  run: (request: Request) => Promise<string>;
}
export interface PermissionRequest {
  title: string;
  kind?: string;
  rawInput?: unknown;
  isSuoTool?: boolean;
}
export interface Request {
  session?: SessionBinding;
  budget?: Budget;
  saveHistory?: (last: string, summary: string) => void;
  onSteer?: (steer: (text: string, consumed: () => void) => void) => void;
  selection?: Selection;
  allowWeb?: boolean;
  codemode?: boolean;
  runId: string;
  backend: string;
  input: string;
  context: TurnContext;
  signal: AbortSignal;
  delta: (text: string, startsReply?: boolean) => void;
  progress?: (event: ProgressUpdate) => void;
  tools: Tools;
  permission: (req: PermissionRequest) => Promise<boolean>;
}
export class Runtimes extends Providers {
  home: string;
  url = "";
  bridges = new Map<string, Tools>();
  acp: AcpPool;
  adapters = discoverAdapters();
  private scanned = Date.now();
  constructor(home: string, store?: Store) {
    super(home, store);
    this.home = home;
    this.acp = new AcpPool(this);
    store?.events.on("session.discarded", (directory: string) =>
      this.acp.closeDirectory(directory),
    );
  }
  close() {
    this.acp.closeAll();
  }
  installed(refresh = false) {
    if (refresh || Date.now() - this.scanned > 30000) {
      this.adapters = discoverAdapters();
      this.scanned = Date.now();
    }
    return Object.keys(this.adapters).sort();
  }
  workerBackends() {
    return this.installed().filter((name) => capabilities(name).background);
  }
  agents(background = false) {
    const connected = new Set(this.configured());
    return [
      ...(background ? this.workerBackends() : this.installed()),
      ...this.availableModels().filter((name) => {
        const provider = parseBackend(name).provider;
        return !!provider && connected.has(provider);
      }),
    ];
  }
  requireAgent(name: string, background = false) {
    ensure(this.agents().includes(name), "Select a connected assistant");
    ensure(
      !background || capabilities(name).background,
      "Select an assistant that supports background tasks",
    );
  }
  window(backend: string) {
    return backend
      ? this.drivers[transportOf(backend)].window?.(backend)
      : undefined;
  }
  scope(backend: string) {
    return [
      transportOf(backend),
      backend && this.drivers[transportOf(backend)].scope(backend),
      webPolicy(this.store?.prefs() ?? {}, backend),
    ];
  }
  async options(backend: string, model?: string): Promise<Controls> {
    const controls = await this.drivers[transportOf(backend)].options(
      backend,
      model,
    );
    return { ...controls, permission: permissionControl };
  }
  async run(req: Request) {
    req.signal.throwIfAborted();
    ensure(req.backend, "Connect a model service or select an external assistant in settings first.");
    return this.drivers[transportOf(req.backend)].run(req);
  }
  async reflect(req: Reflection) {
    req.signal.throwIfAborted();
    this.requireAgent(req.backend, true);
    req.budget.request();
    if (transportOf(req.backend) === "acp") return runAcp(this, req);
    const { models, model, name } = this.piModel(req.backend);
    const apiKey = this.key(name);
    ensure(apiKey, "Configure the model API key");
    const reply = await models.completeSimple(
      model,
      {
        systemPrompt: req.instruction,
        messages: [{ role: "user", timestamp: Date.now(), content: req.input }],
      },
      {
        apiKey,
        signal: req.signal,
        maxTokens: Math.min(model.maxTokens, 8192),
      },
    );
    req.signal.throwIfAborted();
    req.budget.record(reply.usage);
    ensure(reply.stopReason === "stop", "Review did not complete");
    return contentText(reply.content);
  }

  private drivers: Record<Transport, HarnessAdapter> = {
    pi: {
      window: (backend) => this.piModel(backend).model.contextWindow,
      scope: (backend) => {
        const { model } = this.piModel(backend);
        return [model.api, model.baseUrl];
      },
      options: async (backend) => {
        const { levels } = this.piModel(backend);
        return levels.length > 1
          ? {
              effort: {
                currentValue: "",
                options: levels.map((value) => ({ name: value, value })),
              },
            }
          : {};
      },
      run: (request) => runPi(this, request),
    },
    acp: {
      scope: (backend) => this.adapters[backend],
      options: (backend, model) =>
        runAcp(this, {
          probe: true,
          runId: uid("options"),
          backend,
          selection: { model },
          signal: AbortSignal.timeout(20000),
        }),
      run: (request) => runAcp(this, request),
    },
  };
}
