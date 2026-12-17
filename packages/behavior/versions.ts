import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Each commit is scoped to one rule, including when its whole subtree is removed.
export function recordRevision(
  home: string,
  id: string,
  snapshot: object | null,
) {
  const dir = join(home, "tree");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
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
  if (!existsSync(join(dir, ".git"))) git("init", "-q");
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
