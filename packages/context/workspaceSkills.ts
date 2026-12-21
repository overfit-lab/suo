import { parse } from "yaml";
import { checkRelative } from "../host/paths.ts";
import type { InstructionSource } from "./instructions.ts";
import { ensure } from "../storage/index.ts";

const manifest = "SKILL.md";
const maxFolders = 64;
const headerLimit = 16384;
type Skill = { folder: string; description: string };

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

export async function workspaceSkills(
  { host, root }: InstructionSource,
  signal: AbortSignal,
) {
  const folders = await host.skillFolders(root).catch(() => []);
  const skills = new Map<string, Skill>();
  const candidates = folders.sort().slice(0, maxFolders);
  const rows = await Promise.all(
    candidates.map(async (folder) => {
      try {
        if (checkRelative(folder).length !== 1 || folder.length > 255) return;
        const header = await host.readSkill(
          root,
          `${folder}/${manifest}`,
          headerLimit,
        );
        const meta = metadata(header, folder);
        if (meta) return { folder, ...meta };
      } catch {
        // Invalid manifests are isolated from the remaining skills.
      }
    }),
  );
  signal.throwIfAborted();
  for (const row of rows)
    if (row && !skills.has(row.name)) skills.set(row.name, row);
  const index = Array.from(
    skills,
    ([name, skill]) => `${name}: ${skill.description}`,
  );
  if (folders.length > maxFolders)
    index.push(`[First ${maxFolders} folders indexed]`);
  return {
    index: index.join("\n"),
    async read(source: InstructionSource, name: string, file = manifest) {
      const skill = skills.get(name);
      ensure(skill, "Select a skill from this workspace", 403);
      ensure(checkRelative(file).length, "Select a skill file");
      return source.host.readSkill(source.root, `${skill.folder}/${file}`);
    },
  };
}
