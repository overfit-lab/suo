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
import {
  controlsFromCatalog,
  type AcpCatalog,
  type Controls,
  type Selection,
} from "./options.ts";
import { discoverAdapters, discoverAdaptersAsync } from "./discovery.ts";
import { digest, ensure, uid } from "../storage/index.ts";
import type { Tools } from "../contracts/tools.ts";
import type { Budget } from "../autonomy/budget.ts";
import { runPi } from "./pi.ts";
import { runAcp } from "./acp.ts";
import { AcpPool } from "./acpPool.ts";
import { QuotaService } from "./quotas.ts";
import { contentText } from "@earendil-works/pi-ai";
export type Reflection = Pick<
  Request,
  "backend" | "runId" | "signal" | "input" | "selection"
> & {
  instruction: string;
  budget: Budget;
};
export interface UtilityCompletion {
  backend: string;
  systemPrompt: string;
  input: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}
interface HarnessAdapter {
  window?: (backend: string) => number;
  scope: (backend: string) => unknown;
  options?: (backend: string, model?: string) => Promise<Controls>;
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
const ACP_CATALOG_TTL_MS = 30 * 60_000;
const ACP_CATALOG_KIND = "acpCatalog";
const acpCatalogId = (backend: string) => `acp_catalog_${backend}`;

export class Runtimes extends Providers {
  home: string;
  url = "";
  bridges = new Map<string, Tools>();
  acp: AcpPool;
  quotas: QuotaService;
  adapters = discoverAdapters();
  private scanned = Date.now();
  private scanning?: Promise<void>;
  private lifecycle = new AbortController();
  private catalogCache = new Map<string, AcpCatalog>();
  private catalogPending = new Map<string, Promise<AcpCatalog>>();
  constructor(home: string, store?: Store) {
    super(home, store);
    this.home = home;
    this.acp = new AcpPool(this);
    this.quotas = new QuotaService(this);
    store?.events.on("session.discarded", (directory: string) =>
      this.acp.closeDirectory(directory),
    );
  }
  close() {
    this.lifecycle.abort();
    this.acp.closeAll();
  }
  installed(refresh = false) {
    if (refresh) {
      this.adapters = discoverAdapters();
      this.scanned = Date.now();
      this.catalogCache.clear();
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
  private readAcpCatalog(backend: string): AcpCatalog | undefined {
    const cached = this.catalogCache.get(backend);
    if (cached) return cached;
    const row = this.store?.get(acpCatalogId(backend));
    if (!row || row.kind !== ACP_CATALOG_KIND) return undefined;
    const model =
      row.model && typeof row.model === "object"
        ? (row.model as AcpCatalog["model"])
        : undefined;
    const efforts =
      row.efforts && typeof row.efforts === "object"
        ? (row.efforts as AcpCatalog["efforts"])
        : {};
    const updatedAt = typeof row.updatedAt === "number" ? row.updatedAt : 0;
    const catalog: AcpCatalog = {
      ...(model ? { model } : {}),
      efforts,
      updatedAt,
    };
    this.catalogCache.set(backend, catalog);
    return catalog;
  }
  private writeAcpCatalog(backend: string, catalog: AcpCatalog): AcpCatalog {
    this.catalogCache.set(backend, catalog);
    this.store?.put(
      ACP_CATALOG_KIND,
      {
        model: catalog.model ?? null,
        efforts: catalog.efforts,
        updatedAt: catalog.updatedAt,
      },
      acpCatalogId(backend),
    );
    return catalog;
  }
  recordAcpControls(backend: string, controls: Controls): void {
    const existing = this.readAcpCatalog(backend);
    const model = controls.model?.options.length
      ? controls.model
      : existing?.model;
    const efforts: AcpCatalog["efforts"] = { ...(existing?.efforts ?? {}) };
    if (controls.effort?.options.length) {
      const modelId =
        controls.model?.currentValue || existing?.model?.currentValue || "";
      efforts[modelId] = controls.effort;
    }
    if (!model && !Object.keys(efforts).length) return;
    this.writeAcpCatalog(backend, {
      ...(model ? { model } : {}),
      efforts,
      updatedAt: Date.now(),
    });
  }
  refreshAcpCatalog(backend: string): Promise<AcpCatalog> {
    let pending = this.catalogPending.get(backend);
    if (!pending) {
      pending = this.probeAcpCatalog(backend)
        .then((catalog) => this.writeAcpCatalog(backend, catalog))
        .finally(() => {
          this.catalogPending.delete(backend);
        });
      this.catalogPending.set(backend, pending);
    }
    return pending;
  }
  async warmAcpCatalogs(): Promise<void> {
    for (const backend of this.installed()) {
      if (this.lifecycle.signal.aborted) return;
      const catalog = this.readAcpCatalog(backend);
      if (catalog && Date.now() - catalog.updatedAt <= ACP_CATALOG_TTL_MS) {
        continue;
      }
      try {
        await this.refreshAcpCatalog(backend);
      } catch {
        // Prewarm failures should never interrupt startup or block other adapters.
      }
    }
  }
  protected probeAcpCatalog(backend: string): Promise<AcpCatalog> {
    return runAcp(this, {
      catalog: true,
      runId: uid("catalog"),
      backend,
      signal: AbortSignal.any([
        this.lifecycle.signal,
        AbortSignal.timeout(20_000),
      ]),
    });
  }
  async options(backend: string, model?: string): Promise<Controls> {
    const transport = transportOf(backend);
    if (transport === "pi") {
      const controls = (await this.drivers.pi.options?.(backend, model)) ?? {};
      return { ...controls, permission: permissionControl };
    }
    const catalog = this.readAcpCatalog(backend);
    if (catalog) {
      if (Date.now() - catalog.updatedAt > ACP_CATALOG_TTL_MS) {
        void this.refreshAcpCatalog(backend).catch(() => {});
      }
      return {
        ...controlsFromCatalog(catalog, model),
        permission: permissionControl,
      };
    }
    const pooled = this.acp.cachedControls(backend, model);
    if (pooled) {
      this.recordAcpControls(backend, pooled);
      if (pooled.model && pooled.model.options.length > 1) {
        void this.refreshAcpCatalog(backend).catch(() => {});
      }
      return { ...pooled, permission: permissionControl };
    }
    const fresh = await this.refreshAcpCatalog(backend);
    return {
      ...controlsFromCatalog(fresh, model),
      permission: permissionControl,
    };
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
  async completeUtility(req: UtilityCompletion): Promise<string | null> {
    if (this.lifecycle.signal.aborted || req.signal?.aborted) return null;
    if (transportOf(req.backend) !== "pi") return null;
    const { models, model, name, levels } = this.piModel(req.backend);
    const apiKey = this.key(name);
    if (!apiKey) return null;
    const signals = [
      this.lifecycle.signal,
      AbortSignal.timeout(req.timeoutMs ?? 15_000),
    ];
    if (req.signal) signals.push(req.signal);
    const signal = AbortSignal.any(signals);
    const reasoning = levels.includes("minimal")
      ? "minimal"
      : levels.includes("low")
        ? "low"
        : undefined;
    const reply = await models.completeSimple(
      model,
      {
        systemPrompt: req.systemPrompt,
        messages: [{ role: "user", timestamp: Date.now(), content: req.input }],
      },
      {
        apiKey,
        signal,
        maxTokens: Math.min(model.maxTokens, req.maxTokens ?? 128),
        ...(reasoning ? { reasoning } : {}),
      },
    );
    if (signal.aborted || reply.stopReason === "error") return null;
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
      run: (request) => runAcp(this, request),
    },
  };
}
