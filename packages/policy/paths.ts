import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { ensure } from "../storage/index.ts";
import {
  invalidPathCharacters,
  sensitivePath,
} from "../contracts/workspace.ts";

// Full-path credential predicate shared by policy, host and workspace code.
export function credentialPath(path: string) {
  if (/(?:^|[\\/])\.(?:ssh|aws|gnupg|kube|azure)(?:[\\/]|$)/i.test(path))
    return true;
  return /(?:^|[\\/=:])(?:\.(?:env(?:\.[\w-]+)?|netrc|git-credentials|harness_env|pypirc|npmrc|credentials\.json)|id_(?:rsa|dsa|ed25519|ecdsa)|(?:credentials|secrets?)\.(?:json|ya?ml|toml|ini|cfg|conf|env|txt|xml|plist|properties)|[^\\/]+\.(?:key|pem|pfx|p12|kdbx|env)|\.codex[\\/]auth\.json|gh[\\/]hosts\.yml|\.docker[\\/]config\.json)(?:$|[\s"'`),;])/i.test(
    path,
  );
}

export function pathHasSensitiveSegment(path: string) {
  return path.split(/[\\/]/).some((part) => part && sensitivePath.test(part));
}

export function checkPathText(path: string, message = "Enter a valid file path") {
  ensure(
    typeof path === "string" && path.length > 0 && !invalidPathCharacters.test(path),
    message,
  );
  return path;
}

export function relativeParts(path: string): string[] {
  ensure(
    path === "." ||
      (!isAbsolute(path) &&
        !invalidPathCharacters.test(path) &&
        !/[:\\]/.test(path)),
    "Only workspace-relative paths are accepted",
  );
  if (path === ".") return [];
  return path.split("/");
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

export function localSlashes(path: string) {
  return sep === "\\" ? path.replaceAll("\\", "/") : path;
}

export function explicitLocalPath(path: string) {
  return isAbsolute(path) || path === "~" || localSlashes(path).startsWith("~/");
}

export function checkLocalRelative(path: string) {
  const value = localSlashes(path);
  return checkRelative(value.startsWith("./") ? value.slice(2) : value);
}

export function resolveLocalPath(root: string, path: string): string {
  checkPathText(path);
  if (path === ".") return root;
  if (path === "~") return homedir();
  if (localSlashes(path).startsWith("~/")) return resolve(homedir(), path.slice(2));
  return resolve(root, path);
}

export function checkLocalAbsolute(path: string): string {
  checkPathText(path);
  ensure(isAbsolute(path), "Enter an absolute path", 403);
  ensure(
    !credentialPath(path) &&
      !pathHasSensitiveSegment(path.replace(/^\/+/, "")),
    "Hidden paths and credentials are not accessible",
    403,
  );
  return path;
}

export function checkSshFolder(folder: string) {
  ensure(
    typeof folder === "string" &&
      folder.startsWith("/") &&
      folder !== "/" &&
      !invalidPathCharacters.test(folder) &&
      !folder
        .split("/")
        .some(
          (part) => part && (sensitivePath.test(part) || credentialPath(part)),
        ),
    "Enter an absolute path to a dedicated directory on the SSH host",
    403,
  );
  return folder;
}
