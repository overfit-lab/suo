import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { localSkillRoot } from "../host/local.ts";
import { checkRelative } from "../host/paths.ts";
import type { InstructionSource } from "./instructions.ts";

const manifest = "SKILL.md";
const maxFolders = 64;
const headerLimit = 16384;

export type SkillSource = {
  baseDir?: string;
  skillFolders: () => Promise<string[]>;
  readSkill: (rel: string, limit?: number) => Promise<string>;
};

type Skill = {
  folder: string;
  path: string;
  description: string;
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
  return { name, description: desc.trim().replace(/\s+/g, " ").slice(0, 500) };
}

async function scanSource(
  source: SkillSource,
): Promise<{ rows: ({ name: string } & Skill)[]; truncated: boolean }> {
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
        if (meta) {
          const path = source.baseDir
            ? join(source.baseDir, folder, manifest)
            : `.agents/skills/${folder}/${manifest}`;
          return { folder, path, ...meta };
        }
      } catch {
        // Invalid manifests are isolated from the remaining skills.
      }
    }),
  );
  return {
    rows: loaded.filter((row): row is { name: string } & Skill => !!row),
    truncated: folders.length > maxFolders,
  };
}

export async function workspaceSkills(
  { host, root }: InstructionSource,
  signal: AbortSignal,
  extras: SkillSource[] = [],
) {
  const workspaceSource: SkillSource = {
    baseDir: host.kind === "local" ? join(root, ".agents", "skills") : undefined,
    skillFolders: () => host.skillFolders(root),
    readSkill: (rel, limit) => host.readSkill(root, rel, limit),
  };
  const results = await Promise.all([
    scanSource(workspaceSource),
    ...extras.map((extra) => scanSource(extra)),
  ]);
  signal.throwIfAborted();
  const skills = new Map<string, Skill>();
  for (const { rows } of results)
    for (const row of rows)
      if (!skills.has(row.name)) skills.set(row.name, row);
  const index = Array.from(
    skills,
    ([name, skill]) => `- ${name} (${skill.path}): ${skill.description}`,
  );
  if (results.some((r) => r.truncated))
    index.push(`[First ${maxFolders} folders indexed per skill directory]`);
  return {
    index: index.join("\n"),
  };
}
