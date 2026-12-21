import type { Host } from "./types.ts";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { ensure } from "../storage/index.ts";
import {
  invalidPathCharacters,
  sensitivePath,
} from "../contracts/workspace.ts";

export function resolveLocalPath(root: string, path: string): string {
  ensure(
    typeof path === "string" &&
      path.length > 0 &&
      !invalidPathCharacters.test(path) &&
      !/[\x00-\x1f]/.test(path),
    "Enter a valid file path",
  );
  if (path === ".") return root;
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(root, path);
}

export function relativeParts(path: string): string[] {
  ensure(
    path === "." ||
      (!isAbsolute(path) && !invalidPathCharacters.test(path) && !/[:\\\x00-\x1f]/.test(path)),
    "Only workspace-relative paths are accepted",
  );
  if (path === ".") return [];
  return path.split(/[\\/]/);
}

export function checkRelative(path: string): string[] {
  const parts = relativeParts(path);
  for (const part of parts)
    ensure(
      part && !sensitivePath.test(part) && !/[. ]$/.test(part),
      "Hidden paths and credentials are not accessible",
      403,
    );
  return parts;
}

export function checkSshFolder(folder: string) {
  ensure(
    typeof folder === "string" &&
      folder.startsWith("/") &&
      folder !== "/" &&
      !invalidPathCharacters.test(folder) &&
      !folder.split("/").some((part) => part && sensitivePath.test(part)),
    "Enter an absolute path to a dedicated directory on the SSH host",
    403,
  );
  return folder;
}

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
  const parts = checkRelative(path);
  let current = "";
  for (const [i, part] of parts.entries()) {
    current = current ? current + "/" + part : part;
    const stat = await host.lstat(root, current);
    if (!stat.exists && create && i === parts.length - 1) break;
    ensure(
      stat.exists &&
        !stat.symlink &&
        (stat.directory || (stat.file && stat.nlink === 1)),
      "Path does not exist or its type is not allowed",
      403,
    );
  }
  return joined(root, current || ".");
}
