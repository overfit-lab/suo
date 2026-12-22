import { action as userAction } from "../packages/core/commands.ts";
import { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { Suo } from "../packages/core/index.ts";
import { uid } from "../packages/storage/index.ts";
import { installAssistant } from "./assistant.ts";
import { testCore } from "./testCore.ts";
export function fixture(ctx: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "suo-test-"));
  let core = testCore(new Suo(home));
  installAssistant(core);
  ctx.after(async () => {
    await core.close();
    rmSync(home, { force: true, recursive: true });
  });
  return {
    core,
    home,
    restart: async () => {
      await core.close();
      core = testCore(new Suo(home));
      installAssistant(core);
      core.recover();
      return core;
    },
  };
}
export async function idle(core: Suo) {
  core.drain();
  for (let tries = 0; tries < 200; tries++) {
    if (!core.active.size && !core.s.queue().length) return;
    await sleep(10);
  }
  assert.fail("queue timed out");
}
export const input = (text: string) => ({ text, clientMessageId: uid() });

export function authorizeSkill(core: Suo, id: string) {
  const skill = core.s.need(id, "skill");
  return userAction(core, "main", "skill.authorize", {
    id,
    hash: skill.hash,
    confirmed: true,
  });
}
