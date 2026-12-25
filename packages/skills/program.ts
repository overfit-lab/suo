import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillProgramLimits } from "../contracts/skills.ts";
import { ensure, Problem } from "../storage/index.ts";
import { canonical } from "../workspaces/paths.ts";

export type Entry = "program" | "test" | "check";

export type ProgramFailureKind = "timeout" | "aborted" | "failed";

export class SkillProgramError extends Problem {
  readonly kind: ProgramFailureKind;
  readonly entry: Entry;

  constructor(kind: ProgramFailureKind, message: string, entry: Entry) {
    super(message);
    this.kind = kind;
    this.entry = entry;
  }
}

export function programFailureKind(error: unknown, signal?: AbortSignal) {
  if (error instanceof SkillProgramError) return error.kind;
  if (
    signal?.aborted ||
    (error instanceof Error && error.name === "AbortError")
  )
    return "aborted" as const;
  return "failed" as const;
}

const { maxInputBytes, maxResultBytes, maxLogBytes } = skillProgramLimits;

const RUNNER_SOURCE = `import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [entryFile, resultFile] = process.argv.slice(2);
const raw = readFileSync(0, "utf8");
const { input } = raw ? JSON.parse(raw) : { input: undefined };
const mod = await import(pathToFileURL(entryFile).href);
if (typeof mod.main !== "function") {
  throw new Error(\`\${entryFile} must export a main function\`);
}
const value = await mod.main(input);
writeFileSync(resultFile, JSON.stringify({ value: value ?? null }));
`;

function sanitizedEnv(dir: string): NodeJS.ProcessEnv {
  const allow = [
    "PATH",
    "LANG",
    "LC_ALL",
    "TZ",
    "NODE_ENV",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
  ];
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    TMPDIR: dir,
    TEMP: dir,
    TMP: dir,
  };
  for (const key of allow) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function skillArgs(
  runnerFile: string,
  entryFile: string,
  resultFile: string,
  cwd: string,
  dir: string,
): string[] {
  const roots = [
    ...new Set([cwd, canonical(cwd), dir, canonical(dir)]),
  ];
  const fsFlags = roots.flatMap((root) => [
    `--allow-fs-read=${root}`,
    `--allow-fs-write=${root}`,
  ]);
  const netFlag = process.allowedNodeEnvironmentFlags.has("--allow-net")
    ? ["--allow-net"]
    : [];
  return [
    "--permission",
    ...fsFlags,
    ...netFlag,
    runnerFile,
    entryFile,
    resultFile,
  ];
}

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 3000,
      });
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Process already exited.
    }
  }
}

export type ProgramSource = {
  program?: string;
  test?: string;
  check?: string;
};

export async function runProgram(
  skill: ProgramSource,
  entry: Entry,
  input: unknown,
  cwd: string,
  signal: AbortSignal,
  timeout: number,
): Promise<any> {
  ensure(skill.program && skill[entry], "No executable program for this entry");
  ensure(
    Number.isFinite(timeout) && timeout > 0,
    "Skill timeout must be positive",
  );
  if (signal.aborted)
    throw new SkillProgramError("aborted", "Operation aborted", entry);
  let payload: string;
  try {
    payload = JSON.stringify({ input });
  } catch {
    throw new SkillProgramError(
      "failed",
      "Skill input cannot be serialized",
      entry,
    );
  }
  ensure(
    Buffer.byteLength(payload) <= maxInputBytes,
    "Skill input exceeds 2 MiB",
  );
  const rawDir = await mkdtemp(join(tmpdir(), "suo-skill-"));
  const dir = canonical(rawDir);
  const realCwd = canonical(cwd);
  try {
    const runnerFile = join(dir, "_runner.mjs");
    const resultFile = join(dir, "_result.json");
    await writeFile(runnerFile, RUNNER_SOURCE, "utf8");
    for (const name of ["program", "test", "check"] as const) {
      if (typeof skill[name] === "string" && skill[name].length > 0) {
        await writeFile(join(dir, `${name}.mjs`), skill[name], "utf8");
      }
    }
    const entryFile = join(dir, `${entry}.mjs`);

    let timedOut = false;
    let aborted = false;
    let stdout = "";
    let stderr = "";

    const nodeArgs = skillArgs(runnerFile, entryFile, resultFile, realCwd, dir);
    const useBwrap =
      process.env.SUO_LOCAL_EXECUTION === "sandbox" &&
      process.platform === "linux";
    const [command, argv] = useBwrap
      ? [
          "/usr/bin/bwrap",
          [
            "--unshare-user-try",
            "--unshare-pid",
            "--die-with-parent",
            "--new-session",
            "--ro-bind-try",
            "/usr",
            "/usr",
            "--ro-bind-try",
            "/lib",
            "/lib",
            "--ro-bind-try",
            "/lib64",
            "/lib64",
            "--ro-bind-try",
            "/bin",
            "/bin",
            "--ro-bind-try",
            "/etc/resolv.conf",
            "/etc/resolv.conf",
            "--ro-bind-try",
            "/etc/ssl",
            "/etc/ssl",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--bind",
            realCwd,
            realCwd,
            "--bind",
            dir,
            dir,
            "--chdir",
            realCwd,
            "--",
            process.execPath,
            ...nodeArgs,
          ],
        ]
      : [process.execPath, nodeArgs];

    const child = spawn(command, argv, {
      cwd: realCwd,
      env: sanitizedEnv(dir),
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    const append = (current: string, chunk: Buffer) => {
      const next = current + chunk.toString("utf8");
      return next.length > maxLogBytes ? next.slice(-maxLogBytes) : next;
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });

    const onAbort = () => {
      aborted = true;
      killTree(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeout);
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      const exit = Promise.withResolvers<number | null>();
      child.once("error", (error) =>
        exit.reject(
          new SkillProgramError(
            "failed",
            error.message || "Skill process failed to start",
            entry,
          ),
        ),
      );
      child.once("close", (exitCode) => exit.resolve(exitCode));
      child.stdin.on("error", () => {});
      child.stdin.end(payload);
      const code = await exit.promise;
      if (timedOut)
        throw new SkillProgramError("timeout", "Program timed out", entry);
      if (aborted || signal.aborted)
        throw new SkillProgramError("aborted", "Operation aborted", entry);
      if (code !== 0) {
        throw new SkillProgramError(
          "failed",
          stderr.trim() || stdout.trim() || "Skill execution failed",
          entry,
        );
      }
      let raw: string;
      try {
        const info = await stat(resultFile);
        ensure(info.size <= maxResultBytes, "Skill result exceeds 2 MiB");
        raw = await readFile(resultFile, "utf8");
      } catch (error) {
        if (error instanceof Problem) throw error;
        throw new SkillProgramError(
          "failed",
          "Skill produced no result",
          entry,
        );
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || !("value" in parsed))
          throw new Error("Missing result value");
        return parsed.value;
      } catch {
        throw new SkillProgramError(
          "failed",
          "Skill result is invalid",
          entry,
        );
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
