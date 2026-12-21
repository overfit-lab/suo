import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { discoverAdapters } from "../packages/runtimes/discovery.ts";
import { Runtimes } from "../packages/runtimes/index.ts";

test("local discovery follows executable precedence, skips missing commands and never starts candidates", (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "suo-discovery-"));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of [
    "codex",
    "gemini",
    "cursor-agent",
    "example-acp",
    "codex-acp",
    "custom",
  ]) {
    writeFileSync(join(dir, name), `#!/bin/sh\ntouch "${dir}/started"\n`, {
      mode: 0o755,
    });
  }
  writeFileSync(join(dir, "disabled-acp"), "not executable", { mode: 0o644 });
  const result = discoverAdapters(
    [dir],
    JSON.stringify({
      codex: ["custom", "--stdio"],
      missing: ["no-such-command"],
    }),
  );
  assert.deepEqual(
    { ...result },
    {
      gemini: [join(dir, "gemini"), "--acp"],
      cursor: [join(dir, "cursor-agent"), "acp"],
      "example-acp": [join(dir, "example-acp")],
      codex: [join(dir, "custom"), "--stdio"],
    },
  );
  assert.equal(existsSync(join(dir, "started")), false);
  assert.equal(Object.keys(discoverAdapters([], "{}")).length, 0);
  assert.throws(() => discoverAdapters([dir], '{"local":["custom"]}'));
});
test("refresh notices additions and removals and includes discovered assistants in worker backends", (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "suo-rescan-"));
  const original = process.env.PATH;
  ctx.after(() => {
    process.env.PATH = original;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PATH = dir;
  const runtime = new Runtimes(dir);
  const name = "suo-test-acp";
  assert.ok(!runtime.installed().includes(name));
  writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.ok(runtime.installed(true).includes(name));
  assert.ok(runtime.workerBackends().includes(name));
  unlinkSync(join(dir, name));
  assert.ok(!runtime.installed(true).includes(name));
});
