import { join, dirname } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { ensure } from "../storage/index.ts";

export type GitView = { common: string; worktree: string };
// A linked worktree's .git points outside its directory. Mount just the read-only
// objects, refs and index needed for status, log and diff, excluding hooks and config.
function gitMounts(view: GitView) {
  const { common, worktree } = view;
  ensure(
    dirname(worktree) === join(common, "worktrees"),
    "请检查隔离副本的 Git 目录",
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
        "Git 目录已变化，请检查隔离副本",
        409,
      );
      return ["--ro-bind", file, file];
    }),
  ];
}
export function invocation(
  root: string,
  command: string,
  isolated: boolean | GitView,
  remote = false,
) {
  const bash = ["/bin/bash", "--noprofile", "--norc", "-c", command];
  if (!isolated) return ["bash", ...bash.slice(1)];
  ensure(
    remote || (process.platform === "linux" && existsSync("/usr/bin/bwrap")),
    "运行隔离命令需要 Linux 和 Bubblewrap",
    403,
  );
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
    "/usr/bin/bwrap",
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
    ...(typeof isolated === "object" ? gitMounts(isolated) : []),
    "--chdir",
    root,
    "--",
    ...bash,
  ];
}
