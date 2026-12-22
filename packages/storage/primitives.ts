import { randomUUID, createHash } from "node:crypto";

export const uid = (p = "r") =>
  p + "_" + randomUUID().replaceAll("-", "").slice(0, 20);

export const digest = (o: unknown) =>
  createHash("sha256")
    .update(typeof o === "string" || Buffer.isBuffer(o) ? o : JSON.stringify(o))
    .digest("hex");

export class Problem extends Error {
  statusCode: number;
  constructor(message: string, status = 400) {
    super(message);
    this.statusCode = status;
  }
}

export function ensure(v: unknown, message: string, status = 400): asserts v {
  if (!v) throw new Problem(message, status);
}
