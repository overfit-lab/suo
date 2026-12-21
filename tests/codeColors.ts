import assert from "node:assert/strict";
import type { Locator } from "playwright";

export async function checkCodeColors(code: Locator, ...samples: string[]) {
  const colors = await Promise.all(
    samples.map((sample) =>
      code
        .getByText(sample, { exact: true })
        .first()
        .evaluate((node) => getComputedStyle(node).color),
    ),
  );
  const base = await code.evaluate((node) => getComputedStyle(node).color);
  assert.equal(
    new Set([base, ...colors]).size,
    samples.length + 1,
    `Expected distinct syntax colors for ${samples.join(", ")} and plain text, got ${[...colors, base].join(", ")}`,
  );
  return colors;
}
