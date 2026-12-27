import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import nativePath, {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  resolve,
  sep,
} from "node:path";
import { invalidPathCharacters } from "../contracts/workspace.ts";
import { ensure } from "./primitives.ts";

const SAFE_ENV_TEMPLATE =
  /(?:^|[\\/])\.env\.(?:example|sample|template|dist|schema)$/i;
const PUBLIC_KEY_SUFFIX = /(?:^|[\\/])id_(?:rsa|dsa|ed25519|ecdsa)\.pub$/i;

// Single-source credential predicate shared by policy, host, workspace and SSH agent.
// Protects real secret directories and credential files while permitting ordinary
// dotfiles (.gitignore, .github/, .agents/) and source files (credentials.ts, secrets.ts).
export function credentialPath(path: string): boolean {
  if (!path) return false;
  if (SAFE_ENV_TEMPLATE.test(path) || PUBLIC_KEY_SUFFIX.test(path))
    return false;
  if (/(?:^|[\\/])\.(?:ssh|aws|gnupg|kube|azure)(?:[\\/]|$)/i.test(path))
    return true;
  return /(?:^|[\\/=:])(?:\.(?:env(?:\.[\w-]+)?|netrc|git-credentials|harness_env|pypirc|npmrc|credentials\.json)|id_(?:rsa|dsa|ed25519|ecdsa)(?:\.(?!pub\b)[\w-]+)?|(?:credentials|secrets?)\.(?:json|ya?ml|toml|ini|cfg|conf|env|txt|xml|plist|properties)|[^\\/]+\.(?:key|pem|pfx|p12|kdbx|env)|\.codex[\\/]auth\.json|gh[\\/]hosts\.yml|\.docker[\\/]config\.json)(?:$|[\s"'`),;])/i.test(
    path,
  );
}

export function containsPath(parent: string, path: string, namespace?: string) {
  const paths = namespace ? posix : nativePath;
  const child = paths.relative(parent, path);
  return (
    !paths.isAbsolute(child) &&
    child !== ".." &&
    !child.startsWith(".." + paths.sep)
  );
}

export function overlaps(left: string, right: string) {
  return containsPath(left, right) || containsPath(right, left);
}

export function canonical(path: string) {
  let parent = path;
  const suffix: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(parent), ...suffix.reverse());
    } catch {
      if (parent === dirname(parent)) return path;
      suffix.push(basename(parent));
      parent = dirname(parent);
    }
  }
}

export function checkPathText(
  path: string,
  message = "Enter a valid file path",
) {
  ensure(
    typeof path === "string" &&
      path.length > 0 &&
      !invalidPathCharacters.test(path),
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

export function checkRelative(
  path: string,
  allowCredentials = false,
): string[] {
  const parts = relativeParts(path);
  for (const part of parts) {
    ensure(
      part && part !== "." && part !== ".." && !/[ ]$/.test(part),
      "Enter a valid workspace-relative path",
      403,
    );
  }
  ensure(
    allowCredentials || !credentialPath(path),
    "Credentials are not accessible",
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

export function checkLocalRelative(path: string, allowCredentials = false) {
  const value = localSlashes(path);
  return checkRelative(
    value.startsWith("./") ? value.slice(2) : value,
    allowCredentials,
  );
}

export function resolveLocalPath(root: string, path: string): string {
  checkPathText(path);
  if (path === ".") return root;
  if (path === "~") return homedir();
  if (localSlashes(path).startsWith("~/"))
    return resolve(homedir(), path.slice(2));
  return resolve(root, path);
}

export function checkLocalAbsolute(path: string): string {
  checkPathText(path);
  ensure(isAbsolute(path), "Enter an absolute path", 403);
  ensure(!credentialPath(path), "Credentials are not accessible", 403);
  return path;
}

export function localSystemDirectories(root: string): string[] {
  const candidates =
    process.platform === "win32"
      ? [process.env.SystemRoot ?? process.env.windir]
      : ["/etc", "/proc", "/sys", "/dev", "/root"];
  const home = canonical(homedir());
  const realRoot = canonical(root);
  return candidates.filter((dir): dir is string => {
    if (!dir) return false;
    const realDir = canonical(dir);
    return realDir !== home && !containsPath(realDir, realRoot);
  });
}

export function assertLocalPathAccessible(
  home: string,
  root: string,
  target: string,
  real: string,
  options?: { fullAccess?: boolean },
) {
  const artifacts = canonical(join(home, "artifacts"));
  ensure(
    !containsPath(canonical(home), real) ||
      containsPath(canonical(root), real) ||
      containsPath(artifacts, real),
    `Private assistant data is not accessible: ${target}`,
    403,
  );
  if (options?.fullAccess) return;
  ensure(
    !credentialPath(target) && !credentialPath(real),
    `Credentials are not accessible: ${target}`,
    403,
  );
  ensure(
    !localSystemDirectories(root).some((dir) =>
      containsPath(canonical(dir), real),
    ),
    `System files are not accessible: ${target}`,
    403,
  );
  if (containsPath(root, target))
    ensure(
      containsPath(canonical(root), real),
      `Symbolic link escapes the active workspace: ${target}`,
      403,
    );
}

export function checkSshFolder(folder: string) {
  ensure(
    typeof folder === "string" &&
      folder.startsWith("/") &&
      folder !== "/" &&
      !invalidPathCharacters.test(folder) &&
      !folder.split("/").includes("..") &&
      !credentialPath(folder),
    "Enter an absolute path to a dedicated directory on the SSH host",
    403,
  );
  return folder;
}
