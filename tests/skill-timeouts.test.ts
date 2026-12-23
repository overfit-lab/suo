import test from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import {
  skillTimeoutDefaults,
  skillTimeoutPreferenceKeys,
  skillTimeoutSeconds,
} from "../packages/contracts/skills.ts";
import { fixture } from "./fixture.ts";

test("skill timeouts default to Harness values and accept validated overrides", async (t) => {
  assert.deepEqual(skillTimeoutDefaults, {
    program: 600,
    test: 120,
    check: 60,
  });
  assert.equal(skillTimeoutSeconds({}, "program"), 600);
  assert.equal(skillTimeoutSeconds({}, "test"), 120);
  assert.equal(skillTimeoutSeconds({}, "check"), 60);
  const { core } = fixture(t);
  for (const value of ["0", "-1", "abc", "86401"]) {
    await assert.rejects(
      action(core, "main", "config", {
        values: { [skillTimeoutPreferenceKeys.program]: value },
      }),
      /1 至 86400/,
    );
  }
  await action(core, "main", "config", {
    values: {
      [skillTimeoutPreferenceKeys.program]: "30",
      [skillTimeoutPreferenceKeys.test]: "20",
      [skillTimeoutPreferenceKeys.check]: "10",
    },
  });
  assert.equal(skillTimeoutSeconds(core.s.prefs(), "program"), 30);
  assert.equal(skillTimeoutSeconds(core.s.prefs(), "test"), 20);
  assert.equal(skillTimeoutSeconds(core.s.prefs(), "check"), 10);
  await action(core, "main", "config", {
    values: { [skillTimeoutPreferenceKeys.program]: "" },
  });
  assert.equal(skillTimeoutSeconds(core.s.prefs(), "program"), 600);
});

// Subprocess timeout tests exercise the real OS timer and child-process kill path;
// fake timers cannot cross the spawned process boundary.
test("configured timeouts apply separately to self-test, program, and checker execution", async (t) => {
  const { core } = fixture(t);
  await action(core, "main", "config", {
    values: { [skillTimeoutPreferenceKeys.test]: "1" },
  });
  await assert.rejects(
    core.skills.learn("main", {
      title: "慢自测",
      description: "自测超时",
      program: "export function main(){return {status:'ok'}}",
      test: "export async function main(){await new Promise(r=>setTimeout(r,1500));return true}",
    }),
    /timed out/,
  );
  await action(core, "main", "config", {
    values: {
      [skillTimeoutPreferenceKeys.test]: "10",
      [skillTimeoutPreferenceKeys.program]: "1",
    },
  });
  const slowProgram = await core.skills.learn("main", {
    title: "慢运行",
    description: "运行超时",
    program:
      "export async function main(){await new Promise(r=>setTimeout(r,1500));return {status:'ok'}}",
    test: "export function main(){return true}",
  });
  await assert.rejects(
    core.skills.execute("main", slowProgram.id, {}),
    /timed out/,
  );
  await action(core, "main", "config", {
    values: {
      [skillTimeoutPreferenceKeys.program]: "10",
      [skillTimeoutPreferenceKeys.check]: "1",
    },
  });
  const slowCheck = await core.skills.learn("main", {
    title: "慢检查",
    description: "检查超时",
    program: "export function main(){return {status:'ok'}}",
    test: "export function main(){return true}",
    check:
      "export async function main(){await new Promise(r=>setTimeout(r,1500));return true}",
  });
  await assert.rejects(
    core.skills.execute("main", slowCheck.id, {}),
    /timed out/,
  );
});
