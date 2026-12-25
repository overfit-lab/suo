import { win32 } from "node:path";
import { credentialPath } from "../shared/paths.ts";
import { programEffect } from "./programs.ts";
import { shellTargets } from "./shell.ts";
import { strongestEffect, type Effect } from "./effects.ts";

const queries = new Set([
  "get-location",
  "pwd",
  "get-childitem",
  "ls",
  "dir",
  "get-content",
  "cat",
  "get-item",
  "test-path",
  "resolve-path",
  "write-output",
  "echo",
  "whoami",
  "select-string",
]);

const deletions = new Set([
  "remove-item",
  "ri",
  "del",
  "erase",
  "rd",
  "rmdir",
]);

function tokenizePowerShell(command: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  for (const match of command.matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}

export function commandTargets(
  tool: string,
  command: string,
  root: string,
  namespace?: string,
  programs?: Set<string>,
) {
  if (tool !== "powershell")
    return shellTargets(command, root, programs, !!namespace);
  programs?.add("powershell");
  const segments = command.split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean);
  const effects: Effect[] = [];
  const targets: { path: string; effect: Effect }[] = [];
  const hasSubexpression = /\$\(|`/.test(command);
  const hasRedirect = /(?:^|[^-])>>?|\bOut-File\b|\bSet-Content\b|\bAdd-Content\b/i.test(
    command,
  );
  for (const segment of segments) {
    const [first = "", ...args] = tokenizePowerShell(segment.trim());
    if (!first) continue;
    const program = first.toLowerCase().replace(/\.exe$/, "");
    programs?.add(program);
    const effect: Effect = hasSubexpression
      ? "irreversible"
      : deletions.has(program)
        ? "delete"
        : queries.has(program)
          ? hasRedirect
            ? "change"
            : "read"
          : programEffect(program, args);
    effects.push(effect);
    if (effect !== "read") {
      for (const arg of args) {
        const value = arg.replace(/^["']|["';]$/g, "");
        if (win32.isAbsolute(value) || /^(?:\.\.[\\/])+/.test(value))
          targets.push({ path: win32.resolve(root, value), effect });
      }
    }
  }
  const overall = effects.length ? strongestEffect(effects) : "change";
  targets.unshift({ path: root, effect: overall });
  if (credentialPath(command))
    targets.push({ path: root, effect: "credentials" });
  return targets;
}
