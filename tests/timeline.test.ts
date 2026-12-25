import { test } from "node:test";
import assert from "node:assert/strict";
import { activeTimelineIndex } from "../apps/web/src/chat/timelineIndex.ts";

const viewport = {
  top: 0,
  bottom: 600,
  atTop: false,
  atBottom: false,
};
const positions = [-900, -600, -300, 0, 300].map((top) => ({
  top,
  bottom: top + 150,
}));
const shifted = (dy: number) =>
  positions.map((item) => ({
    top: item.top + dy,
    bottom: item.bottom + dy,
  }));

test("timeline follows the message crossing the reading line in both directions", () => {
  assert.equal(activeTimelineIndex(shifted(0), viewport), 4);
  assert.equal(activeTimelineIndex(shifted(250), viewport), 3);
  assert.equal(activeTimelineIndex(shifted(500), viewport), 2);
  assert.equal(activeTimelineIndex(shifted(250), viewport), 3);
  assert.equal(activeTimelineIndex(shifted(0), viewport), 4);
});

test("timeline anchors to the first and latest messages at the edges", () => {
  assert.equal(
    activeTimelineIndex(positions, { ...viewport, atTop: true }),
    0,
  );
  assert.equal(
    activeTimelineIndex(positions, { ...viewport, atBottom: true }),
    positions.length - 1,
  );
  assert.equal(activeTimelineIndex([], viewport), -1);
});
