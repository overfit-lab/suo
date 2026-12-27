import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/storage/index.ts";
import { Runtimes } from "../packages/runtimes/index.ts";
import {
  controlsFromCatalog,
  probeCatalog,
  type AcpCatalog,
  type Session,
} from "../packages/runtimes/options.ts";

function makeTempDir(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "suo-acp-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

class StubRuntimes extends Runtimes {
  probeCalls: string[] = [];
  probeHandler: (backend: string) => Promise<AcpCatalog>;

  constructor(
    home: string,
    store: Store,
    probeHandler: (backend: string) => Promise<AcpCatalog>,
  ) {
    super(home, store);
    this.probeHandler = probeHandler;
  }

  protected override probeAcpCatalog(backend: string): Promise<AcpCatalog> {
    this.probeCalls.push(backend);
    return this.probeHandler(backend);
  }
}

test("probeCatalog captures efforts for all models in one session and enforces bounds", async () => {
  const effortByModel: Record<string, string[]> = {
    "model-a": ["low", "medium", "high"],
    "model-b": ["minimal", "xhigh"],
    "model-c": [],
  };
  const makeConfigOptions = (activeModel: string) => {
    const efforts = effortByModel[activeModel] ?? [];
    return [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: activeModel,
        options: [
          { value: "model-a", name: "Model A" },
          { value: "model-b", name: "Model B" },
          { value: "model-c", name: "Model C" },
        ],
      },
      ...(efforts.length
        ? [
            {
              id: "thought_level",
              category: "thought_level",
              type: "select",
              currentValue: efforts[0],
              options: efforts.map((v) => ({ value: v, name: v })),
            },
          ]
        : []),
    ];
  };

  const session: Session = {
    sessionId: "sess-1",
    configOptions: makeConfigOptions("model-a"),
  };
  const switchedTo: string[] = [];
  const catalog = await probeCatalog(session, async (method, params) => {
    assert.equal(method, "session/set_config_option");
    switchedTo.push(params.value);
    return { configOptions: makeConfigOptions(params.value) };
  });

  assert.deepEqual(switchedTo, ["model-b", "model-c"]);
  assert.equal(catalog.model?.currentValue, "model-a");
  assert.equal(catalog.model?.options.length, 3);
  assert.deepEqual(
    catalog.efforts["model-a"]?.options.map((o) => o.value),
    ["low", "medium", "high"],
  );
  assert.deepEqual(
    catalog.efforts["model-b"]?.options.map((o) => o.value),
    ["minimal", "xhigh"],
  );
  assert.equal(catalog.efforts["model-c"], undefined);

  const controlsForB = controlsFromCatalog(catalog, "model-b");
  assert.equal(controlsForB.model?.currentValue, "model-b");
  assert.deepEqual(
    controlsForB.effort?.options.map((o) => o.value),
    ["minimal", "xhigh"],
  );
});

test("Runtimes.options persists ACP catalog in SQLite across restarts and supports SWR", async (t) => {
  const dir = makeTempDir(t);
  const store = new Store(join(dir, "suo.db"));
  t.after(() => store.close());

  const initialCatalog: AcpCatalog = {
    model: {
      currentValue: "claude-sonnet",
      options: [
        { value: "claude-sonnet", name: "Claude Sonnet" },
        { value: "claude-opus", name: "Claude Opus" },
      ],
    },
    efforts: {
      "claude-sonnet": {
        currentValue: "medium",
        options: [
          { value: "low", name: "low" },
          { value: "medium", name: "medium" },
        ],
      },
      "claude-opus": {
        currentValue: "high",
        options: [
          { value: "medium", name: "medium" },
          { value: "high", name: "high" },
          { value: "max", name: "max" },
        ],
      },
    },
    updatedAt: Date.now(),
  };

  // Cold start: probes once, then serves every model instantly
  const rt1 = new StubRuntimes(dir, store, async () => initialCatalog);
  t.after(() => rt1.close());

  const sonnet = await rt1.options("claude", "claude-sonnet");
  const opus = await rt1.options("claude", "claude-opus");
  assert.equal(rt1.probeCalls.length, 1);
  assert.deepEqual(
    sonnet.effort?.options.map((o) => o.value),
    ["low", "medium"],
  );
  assert.deepEqual(
    opus.effort?.options.map((o) => o.value),
    ["medium", "high", "max"],
  );
  assert.ok(opus.permission);

  // Restart (fresh Runtimes sharing same SQLite Store): 0 probes needed
  const rt2 = new StubRuntimes(dir, store, async () => {
    throw new Error("should not probe when fresh catalog is in SQLite");
  });
  t.after(() => rt2.close());

  const restartedOpus = await rt2.options("claude", "claude-opus");
  assert.equal(rt2.probeCalls.length, 0);
  assert.deepEqual(
    restartedOpus.effort?.options.map((o) => o.value),
    ["medium", "high", "max"],
  );

  // Stale catalog in SQLite: returns stale immediately and refreshes in background (SWR)
  store.put(
    "acpCatalog",
    {
      model: initialCatalog.model,
      efforts: initialCatalog.efforts,
      updatedAt: Date.now() - 31 * 60_000,
    },
    "acp_catalog_claude",
  );
  let resolveRefresh!: (catalog: AcpCatalog) => void;
  const refreshedCatalog: AcpCatalog = {
    ...initialCatalog,
    efforts: {
      ...initialCatalog.efforts,
      "claude-opus": {
        currentValue: "ultra",
        options: [{ value: "ultra", name: "ultra" }],
      },
    },
    updatedAt: Date.now(),
  };
  const rt3 = new StubRuntimes(
    dir,
    store,
    () =>
      new Promise<AcpCatalog>((resolve) => {
        resolveRefresh = resolve;
      }),
  );
  t.after(() => rt3.close());

  // Immediately returns stale cached value without waiting for resolveRefresh
  const staleImmediate = await rt3.options("claude", "claude-opus");
  assert.deepEqual(
    staleImmediate.effort?.options.map((o) => o.value),
    ["medium", "high", "max"],
  );
  assert.equal(rt3.probeCalls.length, 1);

  // Once background refresh finishes, subsequent calls get the fresh catalog
  resolveRefresh(refreshedCatalog);
  await new Promise((r) => setTimeout(r, 10));
  const afterRefresh = await rt3.options("claude", "claude-opus");
  assert.deepEqual(
    afterRefresh.effort?.options.map((o) => o.value),
    ["ultra"],
  );
});

test("recordAcpControls merges live controls without losing other models' efforts", async (t) => {
  const dir = makeTempDir(t);
  const store = new Store(join(dir, "suo.db"));
  t.after(() => store.close());

  const rt = new StubRuntimes(dir, store, async () => {
    throw new Error("unexpected probe");
  });
  t.after(() => rt.close());

  rt.recordAcpControls("codex", {
    model: {
      currentValue: "gpt-5.4",
      options: [
        { value: "gpt-5.4", name: "GPT-5.4" },
        { value: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
      ],
    },
    effort: {
      currentValue: "high",
      options: [
        { value: "medium", name: "medium" },
        { value: "high", name: "high" },
      ],
    },
  });

  rt.recordAcpControls("codex", {
    model: {
      currentValue: "gpt-5.4-mini",
      options: [
        { value: "gpt-5.4", name: "GPT-5.4" },
        { value: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
      ],
    },
    effort: {
      currentValue: "low",
      options: [{ value: "low", name: "low" }],
    },
  });

  const mainControls = await rt.options("codex", "gpt-5.4");
  const miniControls = await rt.options("codex", "gpt-5.4-mini");
  assert.deepEqual(
    mainControls.effort?.options.map((o) => o.value),
    ["medium", "high"],
  );
  assert.deepEqual(
    miniControls.effort?.options.map((o) => o.value),
    ["low"],
  );
});

test("warmAcpCatalogs prewarms only adapters missing a fresh catalog", async (t) => {
  const dir = makeTempDir(t);
  const store = new Store(join(dir, "suo.db"));
  t.after(() => store.close());

  store.put(
    "acpCatalog",
    {
      model: { currentValue: "m1", options: [{ value: "m1", name: "M1" }] },
      efforts: {},
      updatedAt: Date.now(),
    },
    "acp_catalog_fresh-agent",
  );

  const rt = new StubRuntimes(dir, store, async (backend) => ({
    model: {
      currentValue: `${backend}-model`,
      options: [{ value: `${backend}-model`, name: backend }],
    },
    efforts: {},
    updatedAt: Date.now(),
  }));
  t.after(() => rt.close());
  rt.adapters = {
    "fresh-agent": ["fresh"],
    "cold-agent": ["cold"],
  };

  await rt.warmAcpCatalogs();
  assert.deepEqual(rt.probeCalls, ["cold-agent"]);
});
