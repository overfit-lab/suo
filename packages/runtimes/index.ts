import type { ProgressUpdate } from "./progress.ts";
import { capabilities } from "./capabilities.ts";
import {
  parseBackend,
  transportOf,
  type Transport,
} from "../contracts/models.ts";
import type { SessionBinding } from "./session.ts";
import { webPolicy } from "../shared/net.ts";
import { permissionControl } from "../contracts/permissions.ts";
import type { TurnContext } from "../context/assembly.ts";
import { Providers } from "./providers.ts";
import type { Store } from "../storage/index.ts";
import { type Controls, type Selection } from "./options.ts";
import { discoverAdapters, discoverAdaptersAsync } from "./discovery.ts";
import { digest, ensure, uid } from "../storage/index.ts";
import type { Tools } from "../contracts/tools.ts";
import type { Budget } from "../autonomy/budget.ts";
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
const OPTIONS_CACHE_TTL_MS = 5 * 60_000;

export class Runtimes extends Providers {
  home: string;
  url = "";
  bridges = new Map<string, Tools>();
  acp: AcpPool;
  adapters = discoverAdapters();
  private scanned = Date.now();
  private scanning?: Promise<void>;
  private optionsCache = new Map<string, { value: Controls; expires: number }>();
  private optionsPending = new Map<string, Promise<Controls>>();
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
    if (refresh) {
      this.adapters = discoverAdapters();
      this.scanned = Date.now();
      this.optionsCache.clear();
    } else if (Date.now() - this.scanned > 30000 && !this.scanning) {
      this.scanning = discoverAdaptersAsync()
        .then((next) => {
          this.adapters = next;
          this.scanned = Date.now();
        })
        .catch(() => {
          this.scanned = Date.now();
        })
        .finally(() => {
          this.scanning = undefined;
        });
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
    const transport = transportOf(backend);
    if (transport === "pi") {
      const controls = await this.drivers.pi.options(backend, model);
      return { ...controls, permission: permissionControl };
    }
    const cacheKey = `${backend}\0${model ?? ""}`;
    const cached = this.optionsCache.get(cacheKey);
    if (cached && cached.expires > Date.now())
      return { ...cached.value, permission: permissionControl };
    const pooled = this.acp.cachedControls(backend, model);
    if (pooled) {
      this.optionsCache.set(cacheKey, {
        value: pooled,
        expires: Date.now() + OPTIONS_CACHE_TTL_MS,
      });
      return { ...pooled, permission: permissionControl };
    }
    let pending = this.optionsPending.get(cacheKey);
    if (!pending) {
      pending = this.drivers.acp
        .options(backend, model)
        .then((controls) => {
          this.optionsCache.set(cacheKey, {
            value: controls,
            expires: Date.now() + OPTIONS_CACHE_TTL_MS,
          });
          return controls;
        })
        .finally(() => {
          this.optionsPending.delete(cacheKey);
        });
      this.optionsPending.set(cacheKey, pending);
    }
    const controls = await pending;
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
        const { model, name } = this.piModel(backend);
        return [model.api, model.baseUrl, digest(this.key(name) ?? "")];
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
