import type { Host } from "./types.ts";
import { join } from "node:path";
import { ensure } from "../storage/index.ts";
import { checkLocalRelative, checkRelative } from "../policy/paths.ts";

export {
  checkRelative,
  checkSshFolder,
  relativeParts,
  resolveLocalPath,
} from "../policy/paths.ts";

export function joined(root: string, rel: string) {
  if (rel === ".") return root;
  return root.replace(/\/+$/, "") + "/" + rel;
}

export async function locate(
  host: Host,
  root: string,
  path: string,
  create = false,
) {
  const parts = host.kind === "local" ? checkLocalRelative(path) : checkRelative(path);
  let current = "";
  for (const part of parts) {
    current = current ? current + "/" + part : part;
    const stat = await host.lstat(root, current);
    if (!stat.exists && create) break;
    ensure(
      stat.exists &&
        !stat.symlink &&
        (stat.directory || (stat.file && stat.nlink === 1)),
      "Path does not exist or its type is not allowed",
      403,
    );
  }
  return host.kind === "local" ? join(root, current) : joined(root, current || ".");
}
