import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalTypeIds,
  branchIds,
  conversationListIds,
  eventIds,
  operationIds,
  phaseIds,
  stopTargetIds,
} from "../packages/contracts/behavior.ts";
import {
  comparisonIds,
  providerIds,
} from "../packages/contracts/tree.ts";
import {
  learningNodeIds,
  thresholdIds,
} from "../packages/contracts/learning.ts";
import { entries, treeForAgent } from "../packages/behavior/root.ts";
import { seed } from "../packages/behavior/seed.ts";
import {
  modelBuiltinNodeNames,
  modelNames,
  modelNameIds,
} from "../packages/behavior/modelNames.ts";
import { ruleGuide } from "../packages/behavior/guide.ts";
import {
  builtinNodeNames,
  uiNames,
} from "../apps/web/src/treeNames.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

const domains = {
  branches: branchIds,
  phases: phaseIds,
  events: eventIds,
  operations: operationIds,
  stopTargets: stopTargetIds,
  lists: conversationListIds,
  providers: providerIds,
  comparisons: comparisonIds,
  learningNodes: learningNodeIds,
  thresholds: thresholdIds,
  approvalTypes: approvalTypeIds,
} as const;

const sorted = (values: readonly string[]) => [...values].toSorted();

test("UI and model display maps cover exactly the shared id sets", () => {
  for (const [domain, ids] of Object.entries(domains)) {
    const expected = sorted(ids);
    const key = domain as keyof typeof domains;
    assert.deepEqual(
      sorted(Object.keys(uiNames[key])),
      expected,
      `UI ${domain} keys`,
    );
    assert.deepEqual(
      sorted(Object.keys(modelNames[key])),
      expected,
      `model ${domain} keys`,
    );
    assert.deepEqual(
      sorted(modelNameIds[key]),
      expected,
      `model ${domain} ids`,
    );
  }
});

test("model names are English while UI names stay Chinese", () => {
  for (const [domain, table] of Object.entries(modelNames)) {
    for (const [id, value] of Object.entries(table)) {
      assert.match(value, /^[\x20-\x7e]+$/, `model ${domain}.${id}`);
    }
  }
  for (const [domain, table] of Object.entries(uiNames)) {
    for (const [id, value] of Object.entries(table)) {
      assert.match(value, /\p{Script=Han}/u, `UI ${domain}.${id}`);
    }
  }
});

test("built-in node titles resolve from ids without being stored in the seed", () => {
  const seeded = [...entries(seed())];
  const ids = sorted(seeded.map((entry) => entry.id));
  assert.deepEqual(sorted(Object.keys(builtinNodeNames)), ids);
  assert.deepEqual(sorted(Object.keys(modelBuiltinNodeNames)), ids);
  for (const entry of seeded) assert.equal(entry.title, undefined, entry.id);
});

test("tree_get exposes English model names and the guide uses them too", async (t) => {
  const { core } = fixture(t);
  const custom = core.tree.save("main", "自定义规则", {
    on: "message.received",
    root: { type: "message", template: "已收到" },
  });
  const tools = registry(core, "main", uid(), AbortSignal.timeout(10000));
  const view = await tools.tree_get.call({});
  assert.equal(view.events["message.received"], modelNames.events["message.received"]);
  assert.equal(view.events.message, modelNames.events.message);
  assert.equal(view.operations.tree_edit, modelNames.operations.tree_edit);
  assert.equal(view.operations.tree_set_learning, modelNames.operations.tree_set_learning);
  assert.equal(view.operations.workspace_guide, modelNames.operations.workspace_guide);
  assert.equal(view.operations.review, modelNames.operations.review);
  assert.equal(view.operations.wait_agents, modelNames.operations.wait_agents);
  assert.equal(view.operations.schedule_outcome, modelNames.operations.schedule_outcome);
  assert.deepEqual(view.branches, modelNames.branches);
  assert.deepEqual(view.stopTargets, modelNames.stopTargets);
  assert.deepEqual(view.guide.parents, modelNames.branches);
  assert.deepEqual(view.guide.phaseNames, modelNames.phases);
  assert.equal(ruleGuide.events["clock.tick"], "Clock tick");
  const dispatch = view.children.find((entry: { id: string }) => entry.id === "dispatch");
  assert.equal(dispatch.title, "Event dispatch");
  const found = dispatch.children.find((entry: { id: string }) => entry.id === custom.id);
  assert.equal(found.title, "自定义规则");

  const seeded = [...entries(core.tree.root())];
  const tree = treeForAgent({ ...core.tree.root(), revision: 0 }) as any;
  assert.equal(tree.children[0].title, "Safety and approvals");
  assert.ok(seeded.every((entry) => entry.id === custom.id || entry.title === undefined));
});
