import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensure, Problem } from "../storage/index.ts";

export type Entry = "program" | "test" | "check";

const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_LOG_BYTES = 16 * 1024;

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

export async function runProgram(
  skill: Record<string, any>,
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
  signal.throwIfAborted();
  const payload = JSON.stringify({ input });
  ensure(
    Buffer.byteLength(payload) <= MAX_INPUT_BYTES,
    "Skill input exceeds 2 MiB",
  );
  const dir = mkdtempSync(join(tmpdir(), "suo-skill-"));
  try {
    const runnerFile = join(dir, "_runner.mjs");
    const resultFile = join(dir, "_result.json");
    writeFileSync(runnerFile, RUNNER_SOURCE, "utf8");
    for (const name of ["program", "test", "check"] as const) {
      if (typeof skill[name] === "string" && skill[name].length > 0) {
        writeFileSync(join(dir, `${name}.mjs`), skill[name], "utf8");
      }
    }
    const entryFile = join(dir, `${entry}.mjs`);

    let timedOut = false;
    let aborted = false;
    let stdout = "";
    let stderr = "";

    const child = spawn(process.execPath, [runnerFile, entryFile, resultFile], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    const append = (current: string, chunk: Buffer) => {
      const next = current + chunk.toString("utf8");
      return next.length > MAX_LOG_BYTES ? next.slice(-MAX_LOG_BYTES) : next;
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
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (exitCode) => resolve(exitCode));
        child.stdin.on("error", () => {});
        child.stdin.end(payload);
      });
      if (timedOut) throw new Problem("Program timed out");
      if (aborted || signal.aborted) throw new Problem("Operation aborted");
      if (code !== 0) {
        throw new Problem(
          stderr.trim() || stdout.trim() || "Skill execution failed",
        );
      }
      const parsed = JSON.parse(readFileSync(resultFile, "utf8"));
      return parsed.value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
