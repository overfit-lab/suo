import { ignoredFolders } from "../contracts/workspace.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  cpSync,
  existsSync,
  lstatSync,
  rmSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { Item } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";
import {
  inspectDirectory,
  type Workspace,
} from "../permissions/directories.ts";
import { taskWorkspace, verifyWorkspace } from "../permissions/projects.ts";
import { credentialPath } from "../permissions/effects.ts";

function git(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-C",
      root,
      ...args,
    ],
    { timeout: 30000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
export function prepareCopy(s: Store, task: Item) {
  if (task.workspace !== "new" || task.copy || task.access.workspace === "none")
    return task;
  return createCopy(s, task, taskWorkspace(s, task));
}
export function createCopy(s: Store, owner: Item, source?: Workspace) {
  ensure(source && !source.ssh, "Select a connected local directory for an isolated copy", 403);
  const root = verifyWorkspace(s, owner.chat || owner.id, source);
  const base = join(s.home, "copies");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(base, owner.id + "-"));
  let worktree = false;
  let view;
  try {
    if (
      existsSync(join(root, ".git")) &&
      resolve(git(root, "rev-parse", "--show-toplevel")) === root
    ) {
      let head = "";
      try {
        head = git(root, "rev-parse", "--verify", "HEAD");
      } catch {
        /* Empty repository. */
      }
      if (head) {
        git(
          root,
          "worktree",
          "add",
          "-b",
          "suo/" + owner.id,
          "--no-checkout",
          folder,
          head,
        );
        worktree = true;
        git(folder, "read-tree", head);
        const common = source.copy?.git?.common ?? join(root, ".git");
        if (
          git(
            folder,
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ) === common
        )
          view = {
            common,
            worktree: git(folder, "rev-parse", "--absolute-git-dir"),
          };
      }
    }
    cpSync(root, folder, {
      recursive: true,
      filter: (path) => {
        if (path === root) return true;
        if (
          ignoredFolders.includes(basename(path)) ||
          credentialPath(relative(root, path))
        )
          return false;
        const stat = lstatSync(path);
        return stat.isDirectory() || (stat.isFile() && stat.nlink === 1);
      },
    });
    return s.patch(owner.id, {
      copy: {
        ...inspectDirectory(folder),
        source,
        worktree,
        git: view,
        ownerId: owner.id,
        branch: worktree ? "suo/" + owner.id : undefined,
      },
    });
  } catch (error) {
    try {
      if (worktree) {
        git(root, "worktree", "remove", "--force", folder);
        git(root, "branch", "-D", "suo/" + owner.id);
      } else {
        rmSync(folder, { recursive: true, force: true });
      }
    } catch {}
    throw error;
  }
}
