import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ensure } from "../storage/index.ts";

function repository(home: string) {
  const dir = join(home, "tree");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Suo",
        "-c",
        "user.email=suo@localhost",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trim();
  return { dir, git, initialized: existsSync(join(dir, ".git")) };
}

export function treeCommits(home: string, offset: number) {
  const { git, initialized } = repository(home);
  const size = 20;
  const rows =
    initialized && git("branch", "--list")
      ? git(
          "log",
          `-${size + 1}`,
          `--skip=${offset}`,
          "--format=%H%x09%aI%x09%s",
        )
      : "";
  const lines = rows ? rows.split("\n") : [];
  const commits = lines.slice(0, size).map((row) => {
    const [sha, date, message] = row.split("\t");
    const [, operation, id] =
      /^Suo (save|delete) rule (.+)$/.exec(message) ?? [];
    return { sha, date, operation, id };
  });
  return {
    commits,
    nextOffset: lines.length > size ? offset + size : undefined,
  };
}

export function treeDiff(home: string, sha: string) {
  const { git, initialized } = repository(home);
  ensure(
    initialized && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha),
    "请选择有效的版本",
  );
  return {
    diff: git(
      "show",
      "--format=",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      sha,
      "--",
      "*.json",
    ),
  };
}

// Each commit is scoped to one rule, including when its whole subtree is removed.
export function recordRevision(
  home: string,
  id: string,
  snapshot: object | null,
) {
  const { dir, git, initialized } = repository(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!initialized) git("init", "-q");
  const file = `${id}.json`;
  const path = join(dir, file);
  const previous = existsSync(path) ? readFileSync(path) : undefined;
  const write = (content: string | Buffer) =>
    writeFileSync(path, content, { mode: 0o600 });
  try {
    if (snapshot) {
      write(JSON.stringify(snapshot, null, 2));
      git("add", "--", file);
    } else {
      rmSync(path, { force: true });
      if (!git("ls-files", "--", file)) return;
    }
    git(
      "commit",
      "--allow-empty",
      "--only",
      "-qm",
      `Suo ${snapshot ? "save" : "delete"} rule ${id}`,
      "--",
      file,
    );
  } catch (error) {
    if (previous) write(previous);
    else rmSync(path, { force: true });
    throw error;
  }
  return git("rev-parse", "HEAD");
}
