import { relative, sep } from "node:path";
import {
  instructions,
  type InstructionSource,
} from "./instructions.ts";
import {
  globalSkillSources,
  workspaceSkillCatalog,
} from "./workspaceSkills.ts";
import { checkRelative, relativeParts, resolveLocalPath } from "../host/paths.ts";
import type { Host } from "../host/types.ts";
import { containsPath } from "../workspaces/paths.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import type { ContextHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";
import { ensure } from "../storage/index.ts";
import { textPage } from "../shared/pages.ts";

function safeRelative(path: string) {
  const parts = checkRelative(path);
  ensure(
    parts.length > 0 &&
      parts.every((part) => part !== "." && part !== ".."),
    "Only paths inside the workspace are accepted",
    403,
  );
  return parts.join("/");
}

function folderList(path: string, kind: "file" | "dir") {
  if (path === ".") return ["."];
  const parts = path.split("/");
  if (kind === "file") parts.pop();
  const folders = ["."];
  let current = "";
  for (const part of parts) {
    if (!part || part === ".") continue;
    current = current ? `${current}/${part}` : part;
    folders.push(current);
  }
  return folders;
}

export class WorkspaceGuidance {
  private seen = new Set<string>();
  private work: Pick<ContextHost, "s">;
  private open: () => Promise<{ host: Host; root: string }>;

  constructor(
    work: Pick<ContextHost, "s">,
    _run: RunContext,
    _workspace: WorkspaceRef,
    open: () => Promise<{ host: Host; root: string }>,
  ) {
    this.work = work;
    this.open = open;
  }

  private relativePath(root: string, host: Host, path: string): string | undefined {
    if (host.kind === "local") {
      try {
        const target = resolveLocalPath(root, path);
        if (!containsPath(root, target)) return;
        const rel = relative(root, target).split(sep).join("/");
        return rel || ".";
      } catch {
        return;
      }
    }
    try {
      if (path === ".") return ".";
      const parts = relativeParts(path);
      if (parts.some((part) => part === "." || part === "..")) return;
      return parts.join("/");
    } catch {
      return;
    }
  }

  private async load(
    source: InstructionSource,
    path: string,
    kind: "file" | "dir",
    signal: AbortSignal,
    seen: Set<string>,
    includeSkills = false,
  ) {
    const rel = this.relativePath(source.root, source.host, path);
    if (rel === undefined) return "";
    const guide = await instructions(
      source,
      folderList(rel, kind),
      signal,
      false,
      seen,
    );
    if (!includeSkills) return guide;
    const { index } = await workspaceSkillCatalog(
      source,
      signal,
      globalSkillSources(this.work.s.home),
    );
    return [guide, index].filter(Boolean).join("\n\n");
  }

  async guide(path: string, offset: number, signal: AbortSignal) {
    const clean = !path || path === "." ? "." : safeRelative(path);
    const source = await this.open();
    const text = await this.load(
      source,
      clean,
      "dir",
      signal,
      new Set<string>(),
      clean === ".",
    );
    return textPage(text, offset, 16000);
  }

  async skill(
    name: string,
    file: string,
    offset: number,
    signal: AbortSignal,
  ) {
    const source = await this.open();
    const catalog = await workspaceSkillCatalog(
      source,
      signal,
      globalSkillSources(this.work.s.home),
    );
    const entry = catalog.skills.find((row) => row.name === name);
    ensure(entry, "Skill not found", 404);
    const rel = safeRelative(file || "SKILL.md");
    const content = await entry.source.readSkill(
      `${entry.folder}/${rel}`,
      2_000_000,
    );
    return textPage(content, offset, 16000);
  }

  async attach(
    result: unknown,
    path: string,
    kind: "file" | "dir",
    signal: AbortSignal,
  ) {
    const source = await this.open();
    const guide = await this.load(
      source,
      path,
      kind,
      signal,
      this.seen,
    );
    if (!guide) return result;
    if (result && typeof result === "object" && !Array.isArray(result))
      return { ...(result as Record<string, unknown>), workspaceGuide: guide };
    return result;
  }
}
