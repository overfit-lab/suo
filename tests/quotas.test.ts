import test from "node:test";
import assert from "node:assert/strict";
import {
  applyResetWindows,
  parseAgyUsage,
  parseClaudeConfig,
  parseCodexSessionTail,
  parseOpenCodeGoUsage,
  QuotaService,
  resolveOpenCodeGoBase,
} from "../packages/runtimes/quotas.ts";

test("parseOpenCodeGoUsage extracts rolling, weekly and monthly meters", () => {
  assert.equal(
    resolveOpenCodeGoBase("https://opencode.ai/zen/go/v1/"),
    "https://opencode.ai/inference/go/v1",
  );
  const account = parseOpenCodeGoUsage({
    usage: {
      rolling: { percent: 36.5, resetsAt: "2026-12-28T05:00:00Z" },
      weekly: { percent: 18, resetsAt: "2027-01-01T00:00:00Z" },
      monthly: { percent: 9 },
    },
  });
  assert.ok(account);
  assert.equal(account.provider, "opencode-go");
  assert.deepEqual(account.windows, [
    { name: "5 hours", used: 36.5, resetsAt: "2026-12-28T05:00:00Z" },
    { name: "Weekly", used: 18, resetsAt: "2027-01-01T00:00:00Z" },
    { name: "Monthly", used: 9 },
  ]);
});

test("parseCodexSessionTail extracts rate_limits and skips non-openai providers", () => {
  const skipped = parseCodexSessionTail(
    '{"model_provider":"anthropic"}',
    '{"payload":{"rate_limits":{"primary":{"used_percent":50}}}}',
  );
  assert.equal(skipped, null);

  const parsed = parseCodexSessionTail(
    '{"model_provider":"openai"}',
    [
      '{"type":"msg","text":"hello"}',
      JSON.stringify({
        timestamp: "2026-12-27T15:00:00Z",
        payload: {
          rate_limits: {
            limit_id: "codex",
            plan_type: "plus",
            primary: {
              used_percent: 42,
              window_minutes: 300,
              resets_at: 1798400000,
            },
            secondary: {
              used_percent: 15,
              window_minutes: 10080,
              resets_at: 1798900000,
            },
          },
        },
      }),
    ].join("\n"),
  );
  assert.ok(parsed);
  assert.equal(parsed.account.plan, "plus");
  assert.equal(parsed.account.windows.length, 2);
  assert.equal(parsed.account.windows[0].name, "5 hours");
  assert.equal(parsed.account.windows[0].used, 42);
  assert.equal(parsed.account.windows[1].name, "7 days");
  assert.equal(parsed.account.windows[1].used, 15);
});

test("parseClaudeConfig extracts cachedUsageUtilization and oauth email", () => {
  const parsed = parseClaudeConfig({
    oauthAccount: { emailAddress: "alice@example.com" },
    cachedUsageUtilization: {
      fetchedAtMs: 1798380000000,
      utilization: {
        five_hour: { utilization: 24, resets_at: "2026-12-28T03:00:00Z" },
        seven_day: { utilization: 61, resets_at: "2027-01-02T00:00:00Z" },
      },
    },
  });
  assert.ok(parsed);
  assert.equal(parsed.account.account, "alice@example.com");
  assert.deepEqual(parsed.account.windows, [
    { name: "5 hours", used: 24, resetsAt: "2026-12-28T03:00:00Z" },
    { name: "7 days", used: 61, resetsAt: "2027-01-02T00:00:00Z" },
  ]);
});

test("parseAgyUsage converts remaining % to used % and ignores epoch reset times", () => {
  const account = parseAgyUsage(
    [
      "Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-30T08:24:50Z",
      "Gemini Models\tFive Hour Limit Remaining\t80%\t2026-12-28T02:00:00Z",
      "Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z",
    ].join("\n"),
  );
  assert.ok(account);
  assert.deepEqual(account.windows, [
    {
      name: "Weekly",
      group: "Gemini Models",
      used: 5,
      resetsAt: "2026-12-30T08:24:50.000Z",
    },
    {
      name: "5 hours",
      group: "Gemini Models",
      used: 20,
      resetsAt: "2026-12-28T02:00:00.000Z",
    },
    {
      name: "Weekly",
      group: "Claude and GPT models",
      used: 0,
    },
  ]);
});

test("applyResetWindows zeroes windows whose reset timestamp has passed", () => {
  const now = Date.parse("2026-12-28T04:00:00Z");
  const adjusted = applyResetWindows(
    {
      id: "codex",
      provider: "codex",
      name: "Codex",
      windows: [
        { name: "5 hours", used: 98, resetsAt: "2026-12-28T03:00:00Z" },
        { name: "7 days", used: 40, resetsAt: "2027-01-02T00:00:00Z" },
      ],
    },
    now,
  );
  assert.ok(adjusted);
  assert.deepEqual(adjusted.windows, [
    { name: "5 hours", used: 0 },
    { name: "7 days", used: 40, resetsAt: "2027-01-02T00:00:00Z" },
  ]);
});

test("QuotaService caches within TTL and debounces rapid manual refreshes", async () => {
  let clock = Date.parse("2026-12-28T00:00:00Z");
  let reads = 0;
  const service = new QuotaService(
    { key: () => undefined, adapters: {} },
    {
      now: () => clock,
      sources: [
        {
          name: "stub",
          everyMs: 60_000,
          read: async () => {
            reads++;
            return {
              ok: true,
              accounts: [
                {
                  id: "stub",
                  provider: "opencode-go",
                  name: "OpenCode Go",
                  windows: [{ name: "5 hours", used: reads * 10 }],
                },
              ],
            };
          },
        },
      ],
    },
  );

  const first = await service.get(false);
  assert.equal(reads, 1);
  assert.equal(first.accounts[0].windows[0].used, 10);

  // Within TTL: served from cache without calling read()
  clock += 5_000;
  const cached = await service.get(false);
  assert.equal(reads, 1);
  assert.equal(cached.accounts[0].windows[0].used, 10);

  // Manual refresh within 15s debounce is skipped; after 20s it re-reads
  await service.get(true);
  assert.equal(reads, 1);
  clock += 20_000;
  const refreshed = await service.get(true);
  assert.equal(reads, 2);
  assert.equal(refreshed.accounts[0].windows[0].used, 20);
});
