import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { z } from "zod";

const nativeCommands: Record<string, string[]> = {
  gemini: ["gemini", "--acp"],
  opencode: ["opencode", "acp"],
  cursor: ["cursor-agent", "acp"],
  antigravity: ["agy", "acp"],
  copilot: ["copilot", "--acp"],
  qwen: ["qwen", "--acp"],
  kiro: ["kiro-cli", "acp"],
  kimi: ["kimi", "acp"],
  grok: ["grok", "agent", "stdio"],
  goose: ["goose", "acp"],
  cline: ["cline", "--acp"],
  kilo: ["kilo", "acp"],
};
const overrides = z.record(
  z
    .string()
    .regex(/^[a-zA-Z][\w.-]{0,63}$/)
    .refine((name) => name !== "local" && !(name in Object.prototype)),
  z.array(z.string().min(1)).min(1),
);
const bin = fileURLToPath(new URL("../../node_modules/.bin/", import.meta.url));
function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
export function discoverAdapters(
  directories = [
    bin,
    ...(process.env.PATH || "").split(delimiter),
    join(homedir(), ".local", "bin"),
    join(homedir(), ".npm-global", "bin"),
    join(homedir(), ".bun", "bin"),
  ],
  custom = process.env.SUO_ACP_ADAPTERS || "{}",
) {
  const paths = new Map<string, string>();
  const configured = overrides.parse(JSON.parse(custom));
  const names = new Set(
    [...Object.values(nativeCommands), ...Object.values(configured)].map(
      (command) => command[0],
    ),
  );
  names.add("antigravity");
  const adapters: Record<string, string[]> = Object.create(null);
  for (const directory of new Set(directories.filter(isAbsolute))) {
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      continue;
    }
    for (const file of entries) {
      const name =
        process.platform === "win32" ? file.replace(/\.exe$/i, "") : file;
      if (
        paths.has(name) ||
        (!names.has(name) && !/^[a-z][\w-]{0,58}-acp$/.test(name))
      )
        continue;
      const path = join(directory, file);
      if (executable(path)) paths.set(name, path);
    }
  }
  for (const [id, [name, ...args]] of Object.entries(nativeCommands)) {
    const path = paths.get(name);
    if (path) adapters[id] = [path, ...args];
  }
  if (!adapters.antigravity && paths.has("antigravity"))
    adapters.antigravity = [
      paths.get("antigravity")!,
      "acp",
      "--process-per-session",
    ];
  for (const [name, path] of paths) {
    if (!name.endsWith("-acp")) continue;
    const id =
      name === "codex-acp"
        ? "codex"
        : ["claude-agent-acp", "claude-acp"].includes(name)
          ? "claude"
          : name;
    adapters[id] ??= [path];
  }
  for (const [id, [name, ...args]] of Object.entries(configured)) {
    const path = isAbsolute(name) ? name : paths.get(name);
    if (path && executable(path)) adapters[id] = [path, ...args];
    else delete adapters[id];
  }
  return adapters;
}
