import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { z } from "zod";
import { adapterDescriptors, adapterIdForExecutable } from "./adapters.ts";

const overrides = z.record(
  z
    .string()
    .regex(/^[a-zA-Z][\w.-]{0,63}$/)
    .refine((name) => name !== "local" && !(name in Object.prototype)),
  z.array(z.string().min(1)).min(1),
);
const bin = fileURLToPath(new URL("../../node_modules/.bin/", import.meta.url));

function defaultDirectories() {
  return [
    bin,
    ...(process.env.PATH || "").split(delimiter),
    join(homedir(), ".local", "bin"),
    join(homedir(), ".npm-global", "bin"),
    join(homedir(), ".bun", "bin"),
  ];
}

function candidateNames(configured: Record<string, string[]>) {
  const names = new Set<string>(["antigravity"]);
  for (const entry of adapterDescriptors) {
    names.add(entry.executable);
    for (const alias of entry.aliases ?? []) names.add(alias);
    if (entry.fallback) names.add(entry.fallback.executable);
  }
  for (const command of Object.values(configured)) names.add(command[0]);
  return names;
}

function finalizeAdapters(
  paths: Map<string, string[]>,
  configured: Record<string, string[]>,
  isExecutable: (path: string) => boolean,
) {
  const adapters: Record<string, string[]> = Object.create(null);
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
    if (path && isExecutable(path[0])) adapters[id] = [...path, ...args];
    else delete adapters[id];
  }
  return adapters;
}

function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

async function executableAsync(path: string) {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function bundledAdapter(name: string) {
  try {
    const pkg = fileURLToPath(
      import.meta.resolve(`@agentclientprotocol/${name}/package.json`),
    );
    const entry = JSON.parse(readFileSync(pkg, "utf8")).bin?.[name];
    if (typeof entry !== "string") return;
    const script = join(dirname(pkg), entry);
    if (executable(script)) return [process.execPath, script];
  } catch {
    return;
  }
}

async function bundledAdapterAsync(name: string) {
  try {
    const pkg = fileURLToPath(
      import.meta.resolve(`@agentclientprotocol/${name}/package.json`),
    );
    const entry = JSON.parse(await readFile(pkg, "utf8")).bin?.[name];
    if (typeof entry !== "string") return;
    const script = join(dirname(pkg), entry);
    if (await executableAsync(script)) return [process.execPath, script];
  } catch {
    return;
  }
}

export function discoverAdapters(
  directories = defaultDirectories(),
  custom = process.env.SUO_ACP_ADAPTERS || "{}",
) {
  const paths = new Map<string, string[]>();
  const configured = overrides.parse(JSON.parse(custom));
  const names = candidateNames(configured);
  for (const directory of new Set(directories.filter(isAbsolute))) {
    if (process.platform === "win32" && directory === bin) {
      for (const { executable: execName } of adapterDescriptors) {
        if (!execName.endsWith("-acp") || paths.has(execName)) continue;
        const command = bundledAdapter(execName);
        if (command) paths.set(execName, command);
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
  return finalizeAdapters(paths, configured, executable);
}

export async function discoverAdaptersAsync(
  directories = defaultDirectories(),
  custom = process.env.SUO_ACP_ADAPTERS || "{}",
) {
  const paths = new Map<string, string[]>();
  const configured = overrides.parse(JSON.parse(custom));
  const names = candidateNames(configured);
  for (const directory of new Set(directories.filter(isAbsolute))) {
    if (process.platform === "win32" && directory === bin) {
      for (const { executable: execName } of adapterDescriptors) {
        if (!execName.endsWith("-acp") || paths.has(execName)) continue;
        const command = await bundledAdapterAsync(execName);
        if (command) paths.set(execName, command);
      }
    }
    let entries: string[];
    try {
      entries = await readdir(directory);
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
      if (await executableAsync(path)) paths.set(name, [path]);
    }
  }
  const absoluteChecks = new Map<string, boolean>();
  for (const [, [name]] of Object.entries(configured)) {
    if (isAbsolute(name))
      absoluteChecks.set(name, await executableAsync(name));
  }
  return finalizeAdapters(paths, configured, (target) =>
    absoluteChecks.has(target) ? absoluteChecks.get(target)! : true,
  );
}
