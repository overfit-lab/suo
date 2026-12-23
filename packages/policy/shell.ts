import { parse, forEachChild, type Command, type SyntaxNode } from "unbash";
import path from "node:path";
import type { Effect } from "./effects.ts";
import { credentialPath } from "./paths.ts";
import { literalWord, ShellState, unresolvedPath } from "./shellState.ts";
import { pythonReads } from "./python.ts";
import {
  programEffect,
  shells,
  opaqueInterpreters,
  opaqueEffect,
} from "./programs.ts";
const quotedLiteralPattern = /(["'`])((?:\\.|(?!\1)[^\\\n])+)\1/g;

function inlineIndices(args: string[]) {
  const indices = new Set<number>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (
      arg === "-c" ||
      arg === "-e" ||
      arg === "--eval" ||
      /^-[a-zA-Z]*[ce]$/.test(arg)
    ) {
      indices.add(i);
      if (i + 1 < args.length) {
        indices.add(i + 1);
        i++;
      }
    } else if (arg.startsWith("--eval=")) {
      indices.add(i);
    }
  }
  return indices;
}

function pipelineSources(program: string, args: string[]) {
  if (
    ![
      "find",
      "ls",
      "fd",
      "echo",
      "printf",
      "pwd",
      "realpath",
      "readlink",
      "rg",
    ].includes(program)
  )
    return [];
  const values = args.slice(program === "printf" || program === "fd" ? 1 : 0);
  const sources: string[] = [];
  for (const value of values) {
    if (program === "find" && value.startsWith("-")) break;
    if (value && !value.startsWith("-") && !value.includes("://"))
      sources.push(value);
  }
  return sources.length ? sources : ["."];
}

function searchPatternIndices(
  program: string,
  args: string[],
  gitSub?: string,
) {
  const skip = new Set<number>();
  const isSearch =
    ["rg", "grep", "egrep", "fgrep"].includes(program) ||
    (program === "git" && gitSub === "grep");
  const isGitLog = program === "git" && gitSub === "log";
  if (!isSearch && !isGitLog) return skip;
  let explicitPattern = false;
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (isGitLog) {
      if (arg === "-S" || arg === "-G" || arg === "--grep") {
        if (i + 1 < args.length) skip.add(++i);
      } else if (/^(?:-[SG].+|--grep=)/.test(arg)) {
        skip.add(i);
      }
      continue;
    }
    if (!endOfFlags && (arg === "-e" || arg === "--regexp")) {
      explicitPattern = true;
      if (i + 1 < args.length) skip.add(++i);
      continue;
    }
    if (!endOfFlags && /^--regexp=/.test(arg)) {
      explicitPattern = true;
      skip.add(i);
      continue;
    }
    if (!endOfFlags && (arg === "-f" || arg === "--file")) {
      explicitPattern = true;
      i++;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-")) continue;
    if (!explicitPattern) {
      skip.add(i);
      explicitPattern = true;
    }
  }
  return skip;
}

function cpTargets(args: string[]) {
  const sources: string[] = [];
  const destinations: string[] = [];
  const positional: string[] = [];
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && (arg === "-t" || arg === "--target-directory")) {
      if (i + 1 < args.length) destinations.push(args[++i]);
      continue;
    }
    if (!endOfFlags && arg.startsWith("--target-directory=")) {
      destinations.push(arg.slice("--target-directory=".length));
      continue;
    }
    if (!endOfFlags && (arg === "-S" || arg === "--suffix")) {
      i++;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg !== "-") continue;
    positional.push(arg);
  }
  if (destinations.length) {
    sources.push(...positional);
  } else if (positional.length >= 2) {
    sources.push(...positional.slice(0, -1));
    destinations.push(positional[positional.length - 1]);
  } else {
    destinations.push(...positional);
  }
  return { sources, destinations };
}

type ShellTarget = { effect: Effect; path: string; cleanup?: boolean };
export function shellTargets(
  command: string,
  root: string,
  programs?: Set<string>,
  remote = false,
): ShellTarget[] {
  const paths = remote ? path.posix : path;
  const { basename, resolve } = paths;
  const targets: ShellTarget[] = [];
  const add = (effect: Effect, path: string) => targets.push({ effect, path });
  function scan(source: string, base: string, depth: number) {
    if (depth > 12) {
      add("irreversible", base);
      return;
    }
    let state = new ShellState(base, paths);
    let upstream: string[] = [];
    let outputs: string[] | undefined;
    const path = (value: string) => resolve(state.cwd, value);
    function classify(node: Command) {
      const cwd = state.cwd;
      if (!node.name || node.name.value === "export") {
        for (const part of [...node.prefix, ...node.suffix])
          if (part.type === "Assignment") state.assign(part);
        add("read", cwd);
        return;
      }
      const executable = state.value(node.name);
      let program = basename(executable);
      const args = node.args.map((arg) =>
        arg.type === "Word" ? state.value(arg) : arg.text,
      );
      let piped = false;
      if (
        executable !== program &&
        !/^\/(?:usr\/)?bin\/[^/]+$/.test(executable)
      )
        add("change", cwd);
      while (
        [
          "env",
          "sudo",
          "command",
          "builtin",
          "exec",
          "nohup",
          "time",
          "xargs",
        ].includes(program) &&
        args.length
      ) {
        add("change", cwd);
        programs?.add(program);
        piped ||= program === "xargs";
        while (args.length && (/^-/.test(args[0]) || /^\w+=/.test(args[0]))) {
          const option = args.shift();
          if (
            program === "xargs" &&
            option &&
            ["-n", "-P", "-I", "-L", "-d", "-s"].includes(option)
          )
            args.shift();
        }
        program = basename(args.shift() || "");
      }
      programs?.add(program);
      if (!program || /[$`]/.test(program)) add("irreversible", cwd);
      if (["cd", "pushd", "popd"].includes(program)) {
        if (!state.navigate(program, args)) add("irreversible", cwd);
        else add("read", state.cwd);
        return;
      }
      if (program === "unset") {
        for (const arg of args) state.unset(arg);
      }
      if (outputs) outputs.push(...pipelineSources(program, args).map(path));
      let directory = cwd;
      let customConfig = false;
      if (program === "git") {
        while (args[0]?.startsWith("-")) {
          const flag = args.shift()!;
          if (["-C", "--git-dir", "--work-tree"].includes(flag) && args.length)
            directory = resolve(directory, args.shift()!);
          else if (/^--(?:git-dir|work-tree)=/.test(flag))
            directory = path(flag.slice(flag.indexOf("=") + 1));
          else if (["-c", "--config-env", "--namespace"].includes(flag)) {
            args.shift();
            customConfig = true;
          } else if (/^(?:-c|--config-env=)/.test(flag)) customConfig = true;
        }
      }
      if (shells.has(program)) {
        const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
        if (flag >= 0 && args[flag + 1] !== undefined) {
          scan(args[flag + 1], directory, depth + 1);
          return;
        }
        const helpOnly =
          args.length > 0 &&
          args.every((arg) => /^(?:-v|-V|--version|-h|--help)$/.test(arg));
        if (helpOnly) {
          add("read", directory);
          return;
        }
        const script = args.find((arg) => arg && !arg.startsWith("-"));
        add("irreversible", script ? path(script) : directory);
        return;
      }
      if (program === "eval") {
        add("change", cwd);
        scan(args.join(" "), directory, depth + 1);
        return;
      }
      if (program === "source" || program === ".") {
        const file = args.find((arg) => arg && !arg.startsWith("-"));
        add("irreversible", file ? path(file) : directory);
        return;
      }
      if (program === "find") {
        const index = args.findIndex((arg) =>
          ["-exec", "-execdir", "-ok", "-okdir"].includes(arg),
        );
        if (index >= 0) {
          const child = basename(args[index + 1] || "");
          programs?.add(child);
          add(programEffect(child, args.slice(index + 2)), directory);
        }
      }
      const gitSub = program === "git" ? args[0] : undefined;
      const opaque = opaqueInterpreters.test(program);
      const inline = opaque ? inlineIndices(args) : new Set<number>();
      const patternSkip = searchPatternIndices(program, args, gitSub);
      const reads =
        opaque &&
        executable === program &&
        node.args.every((arg) => arg.type === "Word" && literalWord(arg))
          ? pythonReads(program, args)
          : undefined;
      const effect = reads
        ? "read"
        : opaque
          ? opaqueEffect(args)
          : programEffect(program, args);
      if (effect === "change" && args.some(unresolvedPath))
        add("irreversible", directory);
      if (piped) for (const source of upstream) add(effect, source);
      if (reads) for (const file of reads) add("read", path(file));
      if (
        customConfig ||
        node.prefix.some((part) => part.type === "Assignment")
      )
        add("change", directory);
      const literalPaths: string[] = [];
      if (!["echo", "printf"].includes(program)) {
        if (
          credentialPath(directory) ||
          args.some(
            (arg, index) =>
              !patternSkip.has(index) &&
              !inline.has(index) &&
              (credentialPath(arg) || credentialPath(resolve(directory, arg))),
          )
        )
          add("credentials", directory);
        if (opaque && !reads) {
          for (const match of args.join(" ").matchAll(quotedLiteralPattern)) {
            const literal = match[2];
            if (credentialPath(literal)) add("credentials", directory);
            if (
              /^(?:\.{0,2}\/|[A-Za-z]:[\\/])/.test(literal) &&
              !literal.includes("://")
            )
              literalPaths.push(literal);
          }
        }
      }
      if (
        ["rm", "rmdir", "unlink"].includes(program) &&
        !piped &&
        executable === program
      ) {
        const separator = args.indexOf("--");
        const files = args.filter(
          (arg, index) =>
            arg &&
            (!arg.startsWith("-") || (separator >= 0 && index > separator)),
        );
        if (!files.length) add("delete", directory);
        for (const file of files) {
          const cleanup =
            depth === 0 && !unresolvedPath(file) && !/[*?{}\[\]]/.test(file);
          targets.push({ effect: "delete", path: path(file), cleanup });
        }
        return;
      }
      add(effect, directory);
      for (const literal of literalPaths) add("change", path(literal));
      if (effect !== "read") {
        if (program === "cp") {
          const { sources, destinations } = cpTargets(args);
          for (const src of sources)
            if (src && !src.includes("://"))
              add("read", resolve(directory, src));
          for (const dst of destinations)
            if (dst && !dst.includes("://"))
              add(effect, resolve(directory, dst));
        } else {
          for (let i = 0; i < args.length; i++) {
            if (inline.has(i)) continue;
            const value = args[i].replace(/^--?[\w-]+=/, "");
            if (value && !value.startsWith("-") && !value.includes("://"))
              add(effect, resolve(directory, value));
          }
        }
      } else if (
        ["cat", "head", "tail", "stat", "ls", "find", "wc", "file"].includes(
          program,
        )
      ) {
        for (const arg of args) {
          if (program === "find" && arg.startsWith("-")) break;
          if (arg && !arg.startsWith("-")) add("read", path(arg));
        }
      }
    }
    function visit(node: SyntaxNode) {
      if (node.type === "Pipeline") {
        const outer = { state, upstream, outputs };
        upstream = [];
        for (const stage of node.commands) {
          state = outer.state.fork();
          outputs = [];
          visit(stage);
          upstream.push(...outputs);
        }
        ({ state, upstream, outputs } = outer);
        return;
      }
      if (
        ["Subshell", "CommandExpansion", "ProcessSubstitution"].includes(
          node.type,
        )
      ) {
        const parent = state;
        state = parent.fork();
        forEachChild(node, visit);
        state = parent;
        return;
      }
      if (node.type === "Script" && "errors" in node && node.errors)
        add("irreversible", state.cwd);
      if (node.type === "Command") classify(node);
      if (node.type === "Redirect" && node.target) {
        const value = state.value(node.target);
        const fd =
          [">&", "<&"].includes(node.operator) && /^[\d-]+$/.test(value);
        if (!fd && value !== "/dev/null") {
          if (unresolvedPath(value)) add("irreversible", state.cwd);
          add(node.operator === "<" ? "read" : "change", path(value));
        }
      }
      forEachChild(node, visit);
    }
    visit(parse(source));
  }
  try {
    scan(command, root, 0);
  } catch {
    add("irreversible", root);
  }
  return targets.length ? targets : [{ effect: "change", path: root }];
}
