import type { ProgressUpdate } from "./progress.ts";
import { defaultPermission, permissions } from "../contracts/permissions.ts";
import type { TurnContext } from "../context/assembly.ts";
import { Providers } from "./providers.ts";
import type { Store } from "../storage/index.ts";
import { type Controls, type Selection } from "./options.ts";
import { discoverAdapters } from "./discovery.ts";
import { ensure, uid } from "../storage/index.ts";
import type { Tools } from "../tools/index.ts";
import type { Budget } from "../core/budget.ts";
import { runPi } from "./pi.ts";
import { runAcp, type Probe } from "./acp.ts";
export interface Request {
  budget?: Budget;
  saveHistory?: (last: string, summary: string) => void;
  onSteer?: (steer: (text: string, consumed: () => void) => void) => void;
  selection?: Selection;
  allowWeb?: boolean;
  runId: string;
  backend: string;
  input: string;
  context: TurnContext;
  signal: AbortSignal;
  delta: (text: string) => void;
  progress?: (event: ProgressUpdate) => void;
  tools: Tools;
  permission: (title: string, details: unknown) => Promise<boolean>;
}
export class Runtimes extends Providers {
  home: string;
  url = "";
  bridges = new Map<string, Tools>();
  adapters = discoverAdapters();
  private scanned = Date.now();
  constructor(home: string, store?: Store) {
    super(home, store);
    this.home = home;
  }
  installed(refresh = false) {
    if (refresh || Date.now() - this.scanned > 30000) {
      this.adapters = discoverAdapters();
      this.scanned = Date.now();
    }
    return Object.keys(this.adapters).sort();
  }
  workerBackends() {
    const trusted = new Set(
      process.env.SUO_TRUSTED_WORKERS?.split(",").map((name) => name.trim()),
    );
    return this.installed().filter((name) => trusted.has(name));
  }
  async options(backend: string, model?: string): Promise<Controls> {
    if (backend.startsWith("pi/")) {
      const levels = this.piModel(backend).levels;
      return {
        permission: {
          currentValue: defaultPermission,
          options: [...permissions],
        },
        ...(levels.length > 1
          ? {
              effort: {
                currentValue: "",
                options: levels.map((value) => ({ name: value, value })),
              },
            }
          : {}),
      };
    }
    return this.acp({
      probe: true,
      runId: uid("options"),
      backend,
      selection: { model },
      signal: AbortSignal.timeout(20000),
    });
  }
  async run(req: Request) {
    req.signal.throwIfAborted();
    ensure(req.backend, "请先在设置里连接模型服务或选择外部助手。");
    return req.backend.startsWith("pi/") ? this.pi(req) : this.acp(req);
  }

  pi(req: Request) {
    return runPi(this, req);
  }
  private acp(req: Request): Promise<string>;
  private acp(req: Probe): Promise<Controls>;
  private acp(req: Request | Probe) {
    return runAcp(this, req);
  }
}
