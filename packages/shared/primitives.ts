import { randomUUID, createHash } from "node:crypto";
import type { Item } from "../contracts/index.ts";

export function sanitize(row: Item): Item {
  const {
    savedCopies,
    snapshot,
    program,
    test,
    check,
    examples,
    versions,
    config,
    ...publicFields
  } = row;
  return publicFields;
}

export const uid = (prefix = "r") =>
  prefix + "_" + randomUUID().replaceAll("-", "").slice(0, 20);

export const digest = (value: unknown) =>
  createHash("sha256")
    .update(
      typeof value === "string" || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(value),
    )
    .digest("hex");

export class Problem extends Error {
  statusCode: number;
  constructor(message: string, status = 400) {
    super(message);
    this.statusCode = status;
  }
}

export function ensure(
  condition: unknown,
  message: string,
  status = 400,
): asserts condition {
  if (!condition) throw new Problem(message, status);
}

export function err(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/(bearer\s+|sk-)[\w.\-]+/gi, "[hidden]")
    .slice(0, 1000);
}
