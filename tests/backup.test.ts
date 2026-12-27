import { defaultProjectId } from "../packages/contracts/project.ts";
import { readProfile, writeProfile } from "../packages/storage/profile.ts";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { action } from "../packages/core/commands.ts";
import { treeCommits } from "../packages/behavior/versions.ts";
import { Suo } from "../packages/core/index.ts";
import { testCore } from "./testCore.ts";
import { exportHome, restoreHome } from "../packages/storage/backup.ts";
import { uid } from "../packages/storage/index.ts";
import assert from "node:assert/strict";
test("authenticated backup round trip preserves history while disabling automatic execution", async (ctx) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "suo-roundtrip-")));
  ctx.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "data"),
    dest = join(base, "restored"),
    archive = join(base, "data.suo");
  const pass = uid();
  const core = testCore(new Suo(home));
  writeFileSync(join(home, "AGENTS.md"), "按项目要求运行测试");
  writeFileSync(join(home, "workspace", "工作 记录.md"), "草稿");
  const customDirectory = join(base, "custom");
  await action(core, "main", "project.configure", {
    id: defaultProjectId,
    directory: customDirectory,
    quotaMB: 23,
  });
  writeFileSync(join(customDirectory, "external.txt"), "外部资料");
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
  const schedule = core.schedule("main", "复盘", Date.now() + 60000);
  await action(core, "main", "schedule.outcome", {
    id: schedule.id,
    at: schedule.start,
    outcome: "已记录",
  });
  const file = core.conversations.file("main", "quote.csv", Buffer.from("amount\n12"));
  const rule = core.tree.save("main", "rule", {
    on: "event",
    root: { type: "nothing" },
  });
  core.conversations.send("main", { text: "test", clientMessageId: uid() });
  const memory = core.memory.add("main", {
    scope: "private",
    key: "偏好",
    content: "用中文回复",
  });
  for (const key of ["soul", "user"])
    writeProfile(core.s, key, {
      ...readProfile(core.s, key),
      text: "设定 " + key,
    });
  await core.close();
  await assert.rejects(
    exportHome(home, join(home, "workspace", "data.suo"), pass),
  );
  await exportHome(home, archive, pass);
  await assert.rejects(restoreHome(archive, dest, uid()));
  assert.ok(!existsSync(dest));
  await restoreHome(archive, dest, pass);
  assert.equal(
    readFileSync(join(dest, "AGENTS.md"), "utf8"),
    "按项目要求运行测试",
  );
  assert.ok(existsSync(join(home, "credentials.json")));
  assert.ok(!existsSync(join(dest, "credentials.json")));
  assert.ok(!readFileSync(join(dest, "suo.sqlite")).includes(token));
  const next = testCore(new Suo(dest));
  try {
    assert.equal(next.s.all("occurrence")[0].outcome, "已记录");
    const restored = next.s.need(defaultProjectId).directory;
    assert.equal(restored, join(dest, "workspace"));
    assert.equal(next.s.need(defaultProjectId).quotaMB, 23);
    assert.equal(readFileSync(join(restored, "工作 记录.md"), "utf8"), "草稿");
    assert.equal(existsSync(join(restored, "external.txt")), false);
    for (const key of ["soul", "user"])
      assert.equal(readProfile(next.s, key).text, "设定 " + key);
    assert.equal(next.s.messages("main")[0].text, "test");
    assert.equal(next.s.queue().length, 0);
    assert.equal(next.memory.get("main", memory.id).content, "用中文回复");
    assert.equal(next.runtime.key(custom.id), undefined);
    assert.notEqual(next.runtime.key("opencode-go"), token);
    assert.equal(next.s.need(rule.id).enabled, false);
    assert.equal(next.conversations.readFile(file.id, "main"), "amount\n12");
    assert.ok(treeCommits(next.s, 0).commits.length > 0);
    await assert.rejects(restoreHome(archive, home, pass));
  } finally {
    await next.close();
  }
});
