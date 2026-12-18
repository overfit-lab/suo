import { readProfile, writeProfile } from "../packages/storage/profile.ts";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { Suo } from "../packages/core/index.ts";
import { exportHome, restoreHome } from "../packages/storage/backup.ts";
import { uid } from "../packages/storage/index.ts";
import assert from "node:assert/strict";
test("authenticated backup round trip preserves history while disabling automatic execution", async (ctx) => {
  const base = mkdtempSync(join(tmpdir(), "suo-roundtrip-"));
  ctx.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "data"),
    dest = join(base, "restored"),
    archive = join(base, "data.suo");
  const pass = uid();
  const core = new Suo(home);
  const token = uid("private_key");
  core.runtime.setKey("opencode-go", token);
  const custom = core.runtime.save({
    definition: {
      name: "网关",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
      models: ["demo"],
    },
    key: token,
  });
  const file = core.chats.file("main", "quote.csv", Buffer.from("amount\n12"));
  const rule = core.tree.save("main", "rule", {
    on: "event",
    root: { type: "nothing" },
  });
  core.chats.send("main", { text: "test", clientMessageId: uid() });
  const memory = core.memory.add("main", {
    scope: "private",
    key: "偏好",
    title: "用中文回复",
  });
  for (const key of ["soul", "user"])
    writeProfile(core.s, key, {
      ...readProfile(core.s, key),
      text: "设定 " + key,
    });
  await core.close();
  await exportHome(home, archive, pass);
  await assert.rejects(restoreHome(archive, dest, uid()));
  assert.ok(!existsSync(dest));
  await restoreHome(archive, dest, pass);
  assert.ok(existsSync(join(home, "credentials.json")));
  assert.ok(!existsSync(join(dest, "credentials.json")));
  assert.ok(!readFileSync(join(dest, "suo.sqlite")).includes(token));
  const next = new Suo(dest);
  try {
    for (const key of ["soul", "user"])
      assert.equal(readProfile(next.s, key).text, "设定 " + key);
    assert.equal(next.s.messages("main")[0].text, "test");
    assert.equal(next.s.queue().length, 0);
    assert.equal(next.memory.get("main", memory.id).title, "用中文回复");
    assert.equal(next.runtime.key(custom.id), undefined);
    assert.notEqual(next.runtime.key("opencode-go"), token);
    assert.equal(next.s.need(rule.id).enabled, false);
    assert.equal(next.chats.readFile(file.id, "main"), "amount\n12");
    assert.ok(existsSync(join(dest, "tree", ".git", "HEAD")));
    await assert.rejects(restoreHome(archive, home, pass));
  } finally {
    await next.close();
  }
});
