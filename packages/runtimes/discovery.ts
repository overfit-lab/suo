import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { z } from "zod";
import {
  adapterDescriptors,
  adapterIdForExecutable,
} from "./adapters.ts";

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

function bundledAdapter(name: string) {
  try {
    const pkg = fileURLToPath(import.meta.resolve(`@agentclientprotocol/${name}/package.json`));
    const entry = JSON.parse(readFileSync(pkg, "utf8")).bin?.[name];
    if (typeof entry !== "string") return;
    const script = join(dirname(pkg), entry);
    if (executable(script)) return [process.execPath, script];
  } catch {
    return;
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
  const paths = new Map<string, string[]>();
  const configured = overrides.parse(JSON.parse(custom));
  const names = new Set<string>(["antigravity"]);
  for (const entry of adapterDescriptors) {
    names.add(entry.executable);
    for (const alias of entry.aliases ?? []) names.add(alias);
    if (entry.fallback) names.add(entry.fallback.executable);
  }
  for (const command of Object.values(configured)) names.add(command[0]);
  const adapters: Record<string, string[]> = Object.create(null);
  for (const directory of new Set(directories.filter(isAbsolute))) {
    if (process.platform === "win32" && directory === bin) {
      for (const { executable } of adapterDescriptors) {
        if (!executable.endsWith("-acp") || paths.has(executable)) continue;
        const command = bundledAdapter(executable);
        if (command) paths.set(executable, command);
      }
    }
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      continue;
    }
    for (const file of entries) {
      if (process.platform === "win32" && !/\.exe$/i.test(file)) continue;
      const name =
        process.platform === "win32" ? file.replace(/\.exe$/i, "") : file;
      if (
        paths.has(name) ||
        (!names.has(name) && !/^[a-z][\w-]{0,58}-acp$/.test(name))
      )
        continue;
      const path = join(directory, file);
      if (executable(path)) paths.set(name, [path]);
    }
  }
  for (const entry of adapterDescriptors) {
    const path = paths.get(entry.executable);
    if (path) adapters[entry.id] = [...path, ...entry.args];
    else if (entry.fallback) {
      const fallback = paths.get(entry.fallback.executable);
      if (fallback) adapters[entry.id] = [...fallback, ...entry.fallback.args];
    }
  }
  for (const [name, path] of paths) {
    if (!name.endsWith("-acp")) continue;
    const id = adapterIdForExecutable(name) ?? name;
    adapters[id] ??= path;
  }
  for (const [id, [name, ...args]] of Object.entries(configured)) {
    const path = isAbsolute(name) ? [name] : paths.get(name);
    if (path && executable(path[0])) adapters[id] = [...path, ...args];
    else delete adapters[id];
  }
  return adapters;
}
