import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { QuotaAccount, QuotasResponse } from "../contracts/quotas.ts";
import {
  applyResetWindows,
  parseAgyUsage,
  parseClaudeConfig,
  parseCodexSessionTail,
  parseOpenCodeGoUsage,
  resolveOpenCodeGoBase,
} from "./quotaParsers.ts";

export {
  applyResetWindows,
  parseAgyUsage,
  parseClaudeConfig,
  parseCodexSessionTail,
  parseOpenCodeGoUsage,
  resolveOpenCodeGoBase,
};

const ANSWER_WAIT_MS = 1_500;
const REFRESH_WAIT_MS = 12_000;
const REFRESH_DEBOUNCE_MS = 15_000;
const STALE_AFTER_MS = 15 * 60_000;

const CODEX_DAYS = 7;
const CODEX_FILES = 12;
const CODEX_HEAD_BYTES = 64 * 1024;
const CODEX_TAIL_BYTES = 256 * 1024;

export interface QuotaRuntimeHost {
  key(provider: string): string | undefined;
  adapters: Record<string, string[]>;
  catalog?: { getProvider(id: string): { baseUrl?: string } | undefined };
}

export interface QuotaSource {
  name: string;
  everyMs: number;
  due?: (lastAt: number) => boolean;
  read: (
    refresh: boolean,
    signal: AbortSignal,
  ) => Promise<{
    accounts: QuotaAccount[];
    ok: boolean;
  }>;
}

function fileMtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

function dirNewestMtimeMs(dir: string): number {
  try {
    let newest = 0;
    for (const entry of readdirSync(dir)) {
      const t = fileMtimeMs(join(dir, entry));
      if (t > newest) newest = t;
    }
    return newest;
  } catch {
    return 0;
  }
}

function readCodexLocal(codexHome: string): QuotaAccount | null {
  const root = join(codexHome, "sessions");
  if (!existsSync(root)) return null;
  let dirs = [root];
  for (let depth = 0; depth < 3; depth++) {
    const next: string[] = [];
    for (let i = dirs.length - 1; i >= 0 && next.length < CODEX_DAYS; i--) {
      try {
        const entries = readdirSync(dirs[i], { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .sort((a, b) => a.name.localeCompare(b.name));
        for (let j = entries.length - 1; j >= 0 && next.length < CODEX_DAYS; j--) {
          next.push(join(dirs[i], entries[j].name));
        }
      } catch {
        // Skip unreadable directory.
      }
    }
    next.sort();
    dirs = next;
  }
  const files: { path: string; mtimeMs: number; size: number }[] = [];
  for (const dir of dirs) {
    try {
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith(".jsonl")) continue;
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isFile() && st.size > 0) {
          files.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        }
      }
    } catch {
      // Skip unreadable directory.
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let best: { account: QuotaAccount; atMs: number } | null = null;
  for (const file of files.slice(0, CODEX_FILES)) {
    if (best && file.mtimeMs <= best.atMs) break;
    let fd: number | undefined;
    try {
      fd = openSync(file.path, "r");
      const headLen = Math.min(file.size, CODEX_HEAD_BYTES);
      const headBuf = Buffer.alloc(headLen);
      readSync(fd, headBuf, 0, headLen, 0);
      const tailLen = Math.min(file.size, CODEX_TAIL_BYTES);
      const tailBuf = Buffer.alloc(tailLen);
      readSync(fd, tailBuf, 0, tailLen, file.size - tailLen);
      const parsed = parseCodexSessionTail(
        headBuf.toString("utf8"),
        tailBuf.toString("utf8"),
      );
      if (!parsed) continue;
      const atMs = parsed.atMs || file.mtimeMs;
      if (!best || atMs > best.atMs) {
        best = { account: parsed.account, atMs };
      }
    } catch {
      // Ignore unreadable session file.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  if (!best) return null;
  if (Date.now() - best.atMs > STALE_AFTER_MS) {
    return { ...best.account, asOf: new Date(best.atMs).toISOString() };
  }
  return best.account;
}

function readClaudeLocal(homeDir: string): QuotaAccount | null {
  const confPath = join(homeDir, ".claude.json");
  if (!existsSync(confPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(confPath, "utf8"));
    const parsed = parseClaudeConfig(raw);
    if (!parsed) return null;
    if (Date.now() - parsed.fetchedAtMs > STALE_AFTER_MS) {
      return {
        ...parsed.account,
        asOf: new Date(parsed.fetchedAtMs).toISOString(),
      };
    }
    return parsed.account;
  } catch {
    return null;
  }
}

function execAgyUsage(bin: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      ["usage"],
      {
        timeout: 15_000,
        windowsHide: true,
        signal,
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
      },
      (error, stdout) => {
        const text = String(stdout ?? "");
        if (text.trim()) return resolve(text);
        reject(error ?? new Error("agy usage returned empty output"));
      },
    );
  });
}

interface KeptSource {
  atMs: number;
  toldMs: number;
  accounts: QuotaAccount[];
  reading?: Promise<void>;
}

export class QuotaService {
  private kept = new Map<string, KeptSource>();
  private sources: QuotaSource[];
  private now: () => number;

  constructor(
    runtime: QuotaRuntimeHost,
    options?: {
      sources?: QuotaSource[];
      now?: () => number;
      homeDir?: string;
    },
  ) {
    this.now = options?.now ?? (() => Date.now());
    const userHome = options?.homeDir ?? homedir();
    this.sources = options?.sources ?? [
      {
        name: "opencode-go",
        everyMs: 5 * 60_000,
        read: async (_refresh, signal) => {
          const apiKey = runtime.key("opencode-go");
          if (!apiKey) return { accounts: [], ok: true };
          const base = resolveOpenCodeGoBase(
            runtime.catalog?.getProvider("opencode-go")?.baseUrl,
          );
          try {
            const res = await fetch(`${base}/usage`, {
              headers: {
                Authorization: `Bearer ${apiKey}`,
                Accept: "application/json",
              },
              signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
            });
            if (res.status === 401 || res.status === 403 || res.status === 404) {
              return { accounts: [], ok: true };
            }
            if (!res.ok) return { accounts: [], ok: false };
            const account = parseOpenCodeGoUsage(await res.json());
            return { accounts: account ? [account] : [], ok: true };
          } catch {
            return { accounts: [], ok: false };
          }
        },
      },
      {
        name: "codex",
        everyMs: 60_000,
        read: async () => {
          const codexHome = process.env.CODEX_HOME || join(userHome, ".codex");
          const account = readCodexLocal(codexHome);
          return { accounts: account ? [account] : [], ok: true };
        },
      },
      {
        name: "claude",
        everyMs: 2 * 60_000,
        read: async () => {
          const account = readClaudeLocal(userHome);
          return { accounts: account ? [account] : [], ok: true };
        },
      },
      {
        name: "agy",
        everyMs: 15 * 60_000,
        due: (lastAt) =>
          dirNewestMtimeMs(
            join(userHome, ".gemini", "antigravity-cli", "conversations"),
          ) > lastAt,
        read: async (_refresh, signal) => {
          const convDir = join(
            userHome,
            ".gemini",
            "antigravity-cli",
            "conversations",
          );
          if (!existsSync(convDir)) return { accounts: [], ok: true };
          const bin =
            runtime.adapters.antigravity?.[0] ||
            runtime.adapters.agy?.[0] ||
            "agy";
          try {
            const out = await execAgyUsage(bin, signal);
            const account = parseAgyUsage(out);
            return { accounts: account ? [account] : [], ok: !!account };
          } catch {
            return { accounts: [], ok: false };
          }
        },
      },
    ];
  }

  private start(src: QuotaSource, refresh: boolean): Promise<void> | undefined {
    let entry = this.kept.get(src.name);
    if (!entry) {
      entry = { atMs: 0, toldMs: 0, accounts: [] };
      this.kept.set(src.name, entry);
    }
    if (entry.reading) return entry.reading;
    const now = this.now();
    if (entry.atMs > 0) {
      const age = now - entry.atMs;
      if (refresh) {
        if (age < REFRESH_DEBOUNCE_MS) return undefined;
      } else if (age < src.everyMs) {
        return undefined;
      } else if (src.due && !src.due(entry.atMs)) {
        return undefined;
      }
    }
    const target = entry;
    const job = src
      .read(refresh, AbortSignal.timeout(20_000))
      .then(({ accounts, ok }) => {
        target.atMs = this.now();
        if (ok) {
          target.accounts = accounts;
          target.toldMs = target.atMs;
        }
      })
      .catch(() => {
        target.atMs = this.now();
      })
      .finally(() => {
        target.reading = undefined;
      });
    target.reading = job;
    return job;
  }

  async get(refresh = false): Promise<QuotasResponse> {
    const active: Promise<void>[] = [];
    for (const src of this.sources) {
      const job = this.start(src, refresh);
      if (job) active.push(job);
    }
    let pending = false;
    if (active.length) {
      const waitMs = refresh ? REFRESH_WAIT_MS : ANSWER_WAIT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = Promise.allSettled(active).then(() => false);
      const timeout = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), waitMs);
      });
      pending = await Promise.race([done, timeout]);
      if (timer) clearTimeout(timer);
    }
    const now = this.now();
    const accounts: QuotaAccount[] = [];
    for (const src of this.sources) {
      const entry = this.kept.get(src.name);
      if (!entry) continue;
      for (const raw of entry.accounts) {
        const dated =
          !raw.asOf &&
          entry.toldMs > 0 &&
          entry.atMs - entry.toldMs > STALE_AFTER_MS
            ? { ...raw, asOf: new Date(entry.toldMs).toISOString() }
            : raw;
        const adjusted = applyResetWindows(dated, now);
        if (adjusted) accounts.push(adjusted);
      }
    }
    return pending ? { accounts, pending: true } : { accounts };
  }
}
