import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { localHost, localSkillRoot } from "../host/local.ts";
import { checkRelative } from "../host/paths.ts";
import type { Host } from "../host/types.ts";
import { contextLimits } from "./limits.ts";
import { instructions, type InstructionSource } from "./instructions.ts";

const manifest = "SKILL.md";
const maxFolders = contextLimits.skillFolders;
const headerLimit = contextLimits.skillHeaderBytes;

export type SkillSource = {
  baseDir?: string;
  skillFolders: () => Promise<string[]>;
  readSkill: (rel: string, limit?: number) => Promise<string>;
};

export type SkillEntry = {
  name: string;
  description: string;
  folder: string;
  source: SkillSource;
};

export type SkillCatalog = {
  skills: SkillEntry[];
  index: string;
};

export function globalSkillSources(
  home: string,
  userHome = homedir(),
): SkillSource[] {
  const sources: SkillSource[] = [
    {
      baseDir: join(home, "skills"),
      ...localSkillRoot(home, ["skills"]),
    },
  ];
  if (userHome && resolve(userHome) !== resolve(home)) {
    sources.push({
      baseDir: join(userHome, ".agents", "skills"),
      ...localSkillRoot(userHome, [".agents", "skills"]),
    });
  }
  return sources;
}

function metadata(source: string, folder: string) {
  const header =
    /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!header) return;
  const data = parse(header[1], {
    schema: "failsafe",
    maxAliasCount: 0,
    logLevel: "error",
  });
  const name = data?.name ?? folder;
  const desc = data?.description;
  if (
    typeof name !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ||
    typeof desc !== "string" ||
    !desc.trim()
  )
    return;
  return {
    name,
    description: desc
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, contextLimits.skillDescriptionChars),
  };
}

async function scanSource(
  source: SkillSource,
): Promise<{ rows: SkillEntry[]; truncated: boolean }> {
  const folders = await source.skillFolders().catch(() => []);
  const candidates = folders.sort().slice(0, maxFolders);
  const loaded = await Promise.all(
    candidates.map(async (folder) => {
      try {
        if (checkRelative(folder).length !== 1 || folder.length > 255) return;
        const header = await source.readSkill(
          `${folder}/${manifest}`,
          headerLimit,
        );
        const meta = metadata(header, folder);
        if (meta) return { folder, source, ...meta };
      } catch {
        // Invalid manifests are isolated from the remaining skills.
      }
    }),
  );
  return {
    rows: loaded.filter((row): row is SkillEntry => !!row),
    truncated: folders.length > maxFolders,
  };
}

const emptySignal = new AbortController().signal;

async function loadCatalog(
  { host, root }: InstructionSource,
  signal: AbortSignal,
  extras: SkillSource[],
): Promise<SkillCatalog> {
  const workspaceSource: SkillSource = {
    baseDir: host.kind === "local" ? join(root, ".agents", "skills") : undefined,
    skillFolders: () => host.skillFolders(root),
    readSkill: (rel, limit) => host.readSkill(root, rel, limit),
  };
  const results = await Promise.all(
    [workspaceSource, ...extras].map(async (source) => ({
      source,
      ...(await scanSource(source)),
    })),
  );
  signal.throwIfAborted();
  const skills = new Map<string, SkillEntry>();
  for (const { rows } of results)
    for (const row of rows) if (!skills.has(row.name)) skills.set(row.name, row);
  const entries = Array.from(skills.values());
  const lines = entries.map((row) => `- ${row.name}: ${row.description}`);
  if (results.some((r) => r.truncated))
    lines.push(`[First ${maxFolders} folders indexed per skill directory]`);
  return { skills: entries, index: lines.join("\n") };
}

type CatalogCacheEntry = {
  version: string | number;
  catalog: Promise<SkillCatalog>;
};

const catalogCache = new WeakMap<Host, Map<string, CatalogCacheEntry>>();

function cacheKey(root: string, extras: SkillSource[]) {
  return JSON.stringify([
    root,
    ...extras.map((source) => source.baseDir ?? ""),
  ]);
}

export function invalidateSkillCatalog(host: Host) {
  catalogCache.delete(host);
}

/**
 * Cache a catalog only when the caller supplies a version that changes on
 * workspace or skill edits. A missing version always rescans.
 */
export function cachedSkillCatalog(
  source: InstructionSource,
  signal: AbortSignal,
  extras: SkillSource[],
  version: string | number,
): Promise<SkillCatalog> {
  signal.throwIfAborted();
  let byKey = catalogCache.get(source.host);
  if (!byKey) {
    byKey = new Map();
    catalogCache.set(source.host, byKey);
  }
  const key = cacheKey(source.root, extras);
  let entry = byKey.get(key);
  if (entry?.version !== version) {
    // Decouple cached scan from any individual caller's AbortSignal so one aborted turn
    // cannot poison a shared in-flight promise for concurrent callers.
    const catalog = loadCatalog(source, emptySignal, extras);
    entry = { version, catalog };
    byKey.set(key, entry);
    void catalog.catch(() => {
      if (byKey?.get(key) === entry) byKey.delete(key);
    });
    if (byKey.size > 64) {
      const first = byKey.keys().next();
      if (!first.done && first.value !== key) byKey.delete(first.value);
    }
  }
  if (signal === emptySignal) return entry.catalog;
  return new Promise<SkillCatalog>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    entry!.catalog.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export async function workspaceSkillCatalog(
  source: InstructionSource,
  signal: AbortSignal = emptySignal,
  extras: SkillSource[] = [],
  version?: string | number,
): Promise<SkillCatalog> {
  return version === undefined
    ? loadCatalog(source, signal, extras)
    : cachedSkillCatalog(source, signal, extras, version);
}

export async function workspaceSkills(
  source: InstructionSource,
  signal: AbortSignal,
  extras: SkillSource[] = [],
  version?: string | number,
) {
  const { index } = await workspaceSkillCatalog(source, signal, extras, version);
  return { index };
}

/** Single source registry for personal instructions, workspace rules and skills. */
export async function workspaceInstructionBundle(
  source: InstructionSource,
  home: string,
  signal: AbortSignal,
  version?: string | number,
) {
  const [userInstructions, guide, { index }] = await Promise.all([
    instructions({ host: localHost, root: home }, ["."], signal, true),
    instructions(source, ["."], signal),
    workspaceSkillCatalog(
      source,
      signal,
      globalSkillSources(home),
      version,
    ),
  ]);
  signal.throwIfAborted();
  return {
    userInstructions: userInstructions || undefined,
    guide: guide || undefined,
    skills: index || undefined,
  };
}
