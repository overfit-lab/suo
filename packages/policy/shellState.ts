import type { Assignment, Word, WordPart } from "unbash";
import type { PlatformPath } from "node:path";

function literalPart(part: WordPart): boolean {
  return (
    part.type === "Literal" ||
    part.type === "SingleQuoted" ||
    (part.type === "DoubleQuoted" && part.parts.every(literalPart))
  );
}

export function literalWord(word: Word) {
  return !word.parts || word.parts.every(literalPart);
}

export function unresolvedPath(value: string) {
  return /^~|[$`]/.test(value);
}

export class ShellState {
  cwd: string;
  private previous?: string;
  private stack: string[] = [];
  private variables = new Map<string, string>();
  private paths: PlatformPath;

  constructor(directory: string, paths: PlatformPath) {
    this.cwd = directory;
    this.paths = paths;
  }

  fork() {
    const copy = new ShellState(this.cwd, this.paths);
    copy.previous = this.previous;
    copy.stack = [...this.stack];
    copy.variables = new Map(this.variables);
    return copy;
  }

  private expand(part: WordPart): string {
    if (part.type === "DoubleQuoted") return this.combine(part.parts);
    if (part.type === "SimpleExpansion" || part.type === "ParameterExpansion") {
      const name = /^\$(?:\{(\w+)\}|(\w+))$/.exec(part.text);
      if (!name) return part.text;
      const key = name[1] ?? name[2];
      if (key === "PWD") return this.cwd;
      if (key === "OLDPWD") return this.previous ?? part.text;
      return this.variables.get(key) ?? part.text;
    }
    return "value" in part ? part.value : part.text;
  }

  private combine(parts: readonly WordPart[]) {
    let value = "";
    for (const part of parts) {
      value += this.expand(part);
      if (value.length > 16384)
        throw new Error("Shell word exceeds analysis limit");
    }
    return value;
  }

  value(word: Word) {
    return word.parts ? this.combine(word.parts) : word.value;
  }

  assign(part: Assignment) {
    if (part.value.type !== "Word" || part.append || part.index) {
      this.variables.delete(part.name);
      return;
    }
    this.variables.set(part.name, this.value(part.value));
  }

  unset(name: string) {
    this.variables.delete(name);
  }

  navigate(program: string, args: string[]) {
    const destination = args.find(
      (arg) => arg !== "--" && arg !== "-P" && arg !== "-L",
    );
    let next: string | undefined;
    if (program === "popd" || (program === "pushd" && !destination)) {
      if (destination) return false;
      next = this.stack.pop();
    } else if (destination === "-") next = this.previous;
    else if (destination && !/^[-+~]|[$`*?]/.test(destination))
      next = this.paths.resolve(this.cwd, destination);
    if (!next) return false;
    if (program === "pushd") this.stack.push(this.cwd);
    this.previous = this.cwd;
    this.cwd = next;
    return true;
  }
}
