import type { Host } from "./types.ts";
import { isAbsolute } from "node:path";
import { ensure } from "../storage/index.ts";
import {
  invalidPathCharacters,
  sensitivePath,
} from "../contracts/workspace.ts";

export function relativeParts(path: string): string[] {
  ensure(
    path === "." ||
      (!isAbsolute(path) && !invalidPathCharacters.test(path) && !/[:\\\x00-\x1f]/.test(path)),
    "只接受工作区相对路径",
  );
  if (path === ".") return [];
  return path.split(/[\\/]/);
}

export function checkRelative(path: string): string[] {
  const parts = relativeParts(path);
  for (const part of parts)
    ensure(
      part && !sensitivePath.test(part) && !/[. ]$/.test(part),
      "禁止访问隐藏路径或凭据",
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
    "请填写 SSH 主机上的独立目录绝对路径",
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
      "路径不存在或类型不允许",
      403,
    );
  }
  return joined(root, current || ".");
}
