import { win32 } from "node:path";
import { credentialPath } from "./paths.ts";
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
]);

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
  const [first, ...args] = command.trim().split(/\s+/);
  const program = first.toLowerCase().replace(/\.exe$/, "");
  programs?.add(program);
  const simple = /^[\w.-]+(?:[ \t]+[\w.\\/-]+)*$/u.test(command);
  const known = programEffect(program, args);
  const effects: Effect[] = [];
  if (simple && queries.has(program)) effects.push("read");
  else if (simple && program === "git") effects.push(known);
  else effects.push("irreversible", known);
  const effect = strongestEffect(effects);
  const targets = [{ path: root, effect }];
  if (credentialPath(command) || args.some(credentialPath))
    targets.push({ path: root, effect: "credentials" });
  if (effect !== "read") {
    for (const arg of args) {
      const value = arg.replace(/^["']|["';]$/g, "");
      if (win32.isAbsolute(value) || /^(?:\.\.[\\/])+/.test(value))
        targets.push({ path: win32.resolve(root, value), effect });
    }
  }
  return targets;
}
