import { join, dirname } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import type { GitView } from "../contracts/workspace.ts";
import { ensure } from "../storage/index.ts";

export type { GitView };
export type ExecutionPolicy =
  { mode: "native" } | { mode: "sandbox"; git?: GitView };

export function localExecution(git?: GitView): ExecutionPolicy {
  const mode = process.env.SUO_LOCAL_EXECUTION ?? "native";
  ensure(
    mode === "native" || mode === "sandbox",
    "Set SUO_LOCAL_EXECUTION to native or sandbox",
  );
  if (mode === "native") return { mode };
  requireSandbox();
  return { mode, git };
}

const bubblewrap = "/usr/bin/bwrap";

function requireSandbox() {
  ensure(
    process.platform === "linux" && existsSync(bubblewrap),
    "Sandboxed commands require Linux and Bubblewrap",
    403,
  );
}

export function workspaceShell(remote: boolean, platform = process.platform) {
  return !remote && platform === "win32" ? "powershell" : "bash";
}

// A linked worktree's .git points outside its directory. Mount just the read-only
// objects, refs and index needed for status, log and diff, excluding hooks and config.
function gitMounts(view: GitView) {
  const { common, worktree } = view;
  ensure(
    dirname(worktree) === join(common, "worktrees"),
    "Check the Git directory of the isolated copy",
    409,
  );
  const files = [
    ...["objects", "refs", "packed-refs", "HEAD"].map((file) =>
      join(common, file),
    ),
    ...["HEAD", "index", "commondir"].map((file) => join(worktree, file)),
  ];
  return [
    "--setenv",
    "GIT_OPTIONAL_LOCKS",
    "0",
    ...files.flatMap((file) => {
      if (!existsSync(file)) return [];
      ensure(
        realpathSync(file) === file,
        "Git directory changed; check the isolated copy",
        409,
      );
      return ["--ro-bind", file, file];
    }),
  ];
}
export function sandboxInvocation(
  root: string,
  command: string,
  git?: GitView,
  remote = false,
) {
  if (!remote) requireSandbox();
  const runtime = [
    "/usr",
    "/lib",
    "/lib64",
    "/bin",
    "/sbin",
    "/etc/ld.so.cache",
    "/etc/alternatives",
  ];
  return [
    bubblewrap,
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--setenv",
    "HOME",
    root,
    "--setenv",
    "PATH",
    "/usr/local/bin:/usr/bin:/bin",
    "--setenv",
    "LANG",
    "C.UTF-8",
    ...runtime.flatMap((path) => ["--ro-bind-try", path, path]),
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--bind",
    root,
    root,
    ...(git ? gitMounts(git) : []),
    "--chdir",
    root,
    "--",
    "/bin/bash",
    "--noprofile",
    "--norc",
    "-c",
    command,
  ];
}
