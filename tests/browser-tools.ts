import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Suo } from "../packages/core/index.ts";
import { registry } from "./tools.ts";
import { testCore } from "./testCore.ts";
import { webFixture } from "./web-fixture.ts";

test("Isolated Chromium renders a dynamic page, blocks local requests and gates interaction", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "suo-browse-"));
  const core = testCore(new Suo(root));
  const ctrl = new AbortController();
  t.after(async () => {
    ctrl.abort();
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { url, calls } = await webFixture(t);
  const { browser } = registry(core, "main", "turn", ctrl.signal);
  const first = await browser.call({ action: "open", url: url + "/" });
  assert.match(first.text, /interactive/);
  assert.equal(first.elements[0].name, "链接");
  async function interact(action: string, ref: number, text?: string) {
    const pending = browser.call({ action, ref, text });
    for (let i = 0; i < 100 && !core.waiting.size; i++) await sleep(10);
    const a = core.s.all("approval").find((r) => r.status === "pending");
    assert.ok(a);
    assert.equal(a.details.args.action, action);
    await core.decide(a.id, true, a.hash, a.revision);
    return pending;
  }
  const filled = await interact(
    "fill",
    first.elements.find((e: any) => e.name === "姓名").ref,
    "Suo",
  );
  const edited = await interact(
    "click",
    filled.elements.find((e: any) => e.name === "使用").ref,
  );
  assert.match(edited.text, /Suo/);
  assert.ok(!calls.includes("/priv"));
  const next = await browser.call({ action: "open", url: url + "/next" });
  assert.equal(next.title, "B");
  await browser.call({ action: "close" });
  await assert.rejects(browser.call({ action: "read" }));
});
