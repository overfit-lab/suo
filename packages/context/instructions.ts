import { posix } from "node:path";
import { userInstructionFiles } from "../contracts/workspace.ts";
import { checkRelative, locate } from "../host/paths.ts";
import type { Host } from "../host/types.ts";
import { contextLimits } from "./limits.ts";

const projectFiles = [...userInstructionFiles, "CLAUDE.md"];
export const instructionBytes: number = contextLimits.instructionBytes;
const maxImports = contextLimits.instructionImports;
const maxDepth = contextLimits.instructionDepth;

export function boundedInstructions(text: string, limit: number, note: string) {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const prefix = new TextDecoder().decode(bytes.subarray(0, limit), {
    stream: true,
  });
  return `${prefix}\n[${note}]`;
}

// Markdown examples are documentation, not requests to load other files.
function* imports(text: string) {
  let fence = "";
  for (const line of text.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = "";
    } else if (marker) fence = marker;
    else {
      const prose = line.replace(/(`+).*?\1/g, "");
      for (const match of prose.matchAll(/(?:^|\s)@((?:\\ |[^\s`])+)/g))
        yield match[1].replaceAll("\\ ", " ");
    }
  }
}

export type InstructionSource = { host: Host; root: string };

// The mount is the highest authorized directory, even if a parent is a Git root.
export async function instructions(
  { host, root }: InstructionSource,
  folders: string[],
  signal: AbortSignal,
  user = false,
  seen = new Set<string>(),
) {
  const blocks: string[] = [];
  let remaining = instructionBytes;
  let count = 0;
  async function load(path: string, depth = 0): Promise<boolean> {
    signal.throwIfAborted();
    if (seen.has(path)) return true;
    if (!remaining) return false;
    let text: string;
    try {
      if (host.kind === "local") await locate(host, root, path);
      else checkRelative(path);
      const file = await host.readText(root, path);
      text = file.content.replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*$/gm, "").trim();
    } catch {
      // Optional, unreadable, linked and protected files contribute no instructions.
      return false;
    }
    if (!text) return false;
    seen.add(path);
    const bytes = Buffer.byteLength(text);
    text = boundedInstructions(
      text,
      remaining,
      user
        ? "User instructions truncated"
        : `Instructions truncated. Read ${path} for the rest.`,
    );
    remaining = Math.max(0, remaining - bytes);
    blocks.push(`(from ${path})\n${text}`);
    // Only workspace documents can import files. The application data directory
    // also contains private state that a Markdown reference must never expose.
    if (!user && depth < maxDepth && remaining) {
      for (const item of imports(text)) {
        if (count++ >= maxImports || !remaining) break;
        if (item.startsWith("~") || posix.isAbsolute(item)) continue;
        const target = posix.join(posix.dirname(path), item);
        if (target.length <= 1000) await load(target, depth + 1);
      }
    }
    return true;
  }
  for (const folder of folders) {
    if (!remaining) break;
    for (const name of user ? userInstructionFiles : projectFiles)
      if (await load(posix.join(folder, name))) break;
    if (!user) await load(posix.join(folder, "CLAUDE.local.md"));
  }
  signal.throwIfAborted();
  return blocks.join("\n\n");
}
