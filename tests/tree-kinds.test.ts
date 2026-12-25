import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nodeKinds } from "../apps/web/src/tree/treeKinds.ts";
import { entries } from "../packages/behavior/root.ts";
import { seed } from "../packages/behavior/seed.ts";
import {
  actionsFor,
  branches,
  modifiers,
} from "../packages/contracts/behavior.ts";
import { operationNames } from "../apps/web/src/tree/treeNames.ts";

test("each built-in and editable behavior node type has a distinct symbol", () => {
  const types = new Set([
    ...branches,
    ...modifiers,
    "condition",
    ...Object.values(actionsFor).flat(),
    ...Array.from(entries(seed()), (entry) => entry.type),
  ]);
  const symbols = new Map<string, string>();
  for (const type of types) {
    const kind = nodeKinds[type];
    assert.ok(kind, `Missing symbol for ${type}`);
    const svg = renderToStaticMarkup(createElement(kind.icon));
    const drawing = svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"));
    assert.ok(drawing, `Empty symbol for ${type}`);
    assert.ok(
      !symbols.has(drawing),
      `${type} shares a symbol with ${symbols.get(drawing)}`,
    );
    symbols.set(drawing, type);
  }
});

test("event and authored reminders have the same name and symbol", () => {
  const notice = Array.from(entries(seed())).find(
    (entry) => entry.type === "remind",
  )!;
  const { title, type } = notice;
  assert.equal(title, undefined);
  assert.equal(type, "remind");
  assert.equal(nodeKinds[type].name, operationNames.notify_owner);
});

test("node categories follow the control flow and action types", () => {
  for (const type of branches) assert.equal(nodeKinds[type].category, "branch");
  for (const type of modifiers)
    assert.equal(nodeKinds[type].category, "modifier");
  assert.equal(nodeKinds.condition.category, "condition");
  for (const type of Object.values(actionsFor).flat())
    assert.equal(nodeKinds[type].category, "action");
});
