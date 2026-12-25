import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mainConversationId } from "../contracts/conversation.ts";
import { fileTracker } from "../workspaces/snapshots.ts";
import { credentialPath } from "../policy/effects.ts";
import { isFullAccess } from "../policy/engine.ts";
import {
  assertLocalPathAccessible,
  explicitLocalPath,
} from "../shared/paths.ts";
import { ignoredFolders } from "../contracts/workspace.ts";
import { processTools } from "./process.ts";
import { createWorkspaceEnv } from "../host/env.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { locate, resolveLocalPath } from "../host/paths.ts";
import { canonical, containsPath } from "../workspaces/paths.ts";
import type { Host } from "../host/types.ts";
import { basename, isAbsolute, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { ensure } from "../storage/index.ts";
import type { ToolHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import type { Expose } from "./index.ts";
import { readOffset } from "../contracts/memory.ts";
import { filePath } from "./fields.ts";
import { runPiEdit, runPiRead, runPiWrite } from "../host/piCoding.ts";
import { WorkspaceGuidance } from "../context/workspaceGuidance.ts";

const execFileAsync = promisify(execFile);
const file = filePath;
const folder = file.default(".");
const IGNORED_SET = new Set(ignoredFolders);

let rgAvailablePromise: Promise<boolean> | undefined;
function hasRipgrep(): Promise<boolean> {
  rgAvailablePromise ??= execFileAsync("rg", ["--version"], {
    timeout: 3000,
  }).then(
    () => true,
    () => false,
  );
  return rgAvailablePromise;
}

async function rgGrep(
  targetDir: string,
  baseRoot: string,
  query: string,
  offset: number,
  signal: AbortSignal,
  allowCredentials = false,
): Promise<{
  items: { path: string; line: number; text: string }[];
  nextOffset: number | null;
}> {
  const args = [
    "--line-number",
    "--no-heading",
    "--color=never",
    "--fixed-strings",
    "--with-filename",
    "--hidden",
    ...ignoredFolders.flatMap((dir) => ["--glob", `!**/${dir}/**`]),
    "--",
    query,
    targetDir,
  ];
  let stdout = "";
  try {
    const out = await execFileAsync("rg", args, {
      cwd: baseRoot,
      signal,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    stdout = out.stdout;
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string };
    if (err.code === 1) stdout = "";
    else if (typeof err.stdout === "string" && err.stdout.length > 0)
      stdout = err.stdout;
    else throw error;
  }
  const items: { path: string; line: number; text: string }[] = [];
  let skipped = 0;
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const firstColon = rawLine.indexOf(":");
    if (firstColon <= 0) continue;
    const secondColon = rawLine.indexOf(":", firstColon + 1);
    if (secondColon <= firstColon) continue;
    const rawPath = rawLine.slice(0, firstColon);
    const lineNum = Number(rawLine.slice(firstColon + 1, secondColon));
    const rowText = rawLine.slice(secondColon + 1);
    const relPath = isAbsolute(rawPath)
      ? relative(baseRoot, rawPath) || rawPath
      : rawPath;
    if (!allowCredentials && credentialPath(relPath)) continue;
    if (skipped < offset) {
      skipped++;
      continue;
    }
    const match = rowText.indexOf(query);
    items.push({
      path: relPath,
      line: Number.isFinite(lineNum) ? lineNum : 1,
      text:
        match >= 0
          ? rowText.slice(Math.max(0, match - 60), match + 160)
          : rowText.slice(0, 220),
    });
    if (items.length === 32) {
      return { items, nextOffset: offset + items.length };
    }
  }
  return { items, nextOffset: null };
}

async function* entries(
  host: Host,
  root: string,
  path: string,
  deep: boolean,
  allowCredentials = false,
): AsyncGenerator<{ path: string; folder: boolean }> {
  const local = host.kind === "local";
  const initial = local
    ? path === "."
      ? "."
      : explicitLocalPath(path)
        ? resolveLocalPath(root, path)
        : path
    : path;
  const queue = [initial];
  let budget = 20_000;
  while (queue.length) {
    const dir = queue.shift()!;
    if (!local) await locate(host, root, dir);
    for (const item of await host.readdir(root, dir)) {
      ensure(--budget >= 0, "Directory is too large; narrow the search");
      const child =
        dir === "."
          ? item.name
          : isAbsolute(dir)
            ? join(dir, item.name)
            : dir + "/" + item.name;
      if (!allowCredentials && credentialPath(child)) continue;
      if (deep && item.folder && !IGNORED_SET.has(item.name)) queue.push(child);
      yield { path: child, folder: item.folder };
    }
  }
}

export function workspaceTools(
  expose: Expose,
  work: ToolHost,
  run: RunContext,
  turnSignal: AbortSignal,
) {
  const workspace = run.workspace;
  if (!workspace) return;
  const ws: WorkspaceRef = workspace;
  const { s } = work;
  const fullAccess = isFullAccess(run);
  const conversationId = run.conversationId ?? mainConversationId;
  const track =
    run.role === "primary" && run.messageId
      ? fileTracker(s, conversationId, run.messageId, workspace)
      : undefined;
  const open = async () => openWorkspaceHost(s, workspace, conversationId);
  const guidance = new WorkspaceGuidance(work, run, workspace, open);
  const page = {
    path: folder.describe("Directory path"),
    offset: readOffset(5000),
  };
  const targetPaths = (args: Record<string, unknown>) => [
    typeof args.path === "string" ? args.path : ".",
  ];
  for (const name of ["ls", "find", "grep"] as const) {
    expose(
      name,
      {
        ls: "List workspace files.",
        find: "Find files by name under path; skips build and dependency folders.",
        grep: "Search UTF-8 files for literal text and return lines; skips build and dependency folders.",
      }[name],
      name === "ls"
        ? page
        : {
            ...page,
            query: z
              .string()
              .min(1)
              .max(300)
              .describe(
                name === "find"
                  ? "File name substring"
                  : "Literal text to search",
              ),
          },
      async (a, active) => {
        const { host, root } = await open();
        const reqOffset = Number(a.offset ?? 0);
        if (host.kind === "local") {
          const target = resolveLocalPath(root, a.path);
          assertLocalPathAccessible(s.home, root, target, canonical(target), {
            fullAccess,
          });
          if (name === "grep" && (await hasRipgrep())) {
            const found = await rgGrep(
              target,
              root,
              String(a.query),
              reqOffset,
              active,
              fullAccess,
            );
            return guidance.attach(
              { items: found.items, skipped: 0, nextOffset: found.nextOffset },
              String(a.path ?? "."),
              "dir",
              active,
            );
          }
        } else if (name === "grep") {
          const quotedQuery = `'${String(a.query).replaceAll("'", "'\\''")}'`;
          const quotedPath = `'${String(a.path || ".").replaceAll("'", "'\\''")}'`;
          const rgGlobs = ignoredFolders
            .map((dir) => `--glob '!${dir}' --glob '!**/${dir}/**'`)
            .join(" ");
          const grepExcludes = ignoredFolders
            .map((dir) => `--exclude-dir=${dir}`)
            .join(" ");
          const job = host.exec(
            root,
            `if command -v rg >/dev/null 2>&1; then rg --line-number --no-heading --color=never --fixed-strings --with-filename ${rgGlobs} -- ${quotedQuery} ${quotedPath}; else grep -rnF ${grepExcludes} -- ${quotedQuery} ${quotedPath}; fi`,
            30,
            active,
            { mode: "native" },
          );
          await job.done;
          const items: { path: string; line: number; text: string }[] = [];
          let skippedRows = 0;
          for (const rawLine of job.state.output.split(/\r?\n/)) {
            if (!rawLine) continue;
            const firstColon = rawLine.indexOf(":");
            if (firstColon <= 0) continue;
            const secondColon = rawLine.indexOf(":", firstColon + 1);
            if (secondColon <= firstColon) continue;
            const relPath = rawLine.slice(0, firstColon).replace(/^\.\//, "");
            if (credentialPath(relPath)) continue;
            if (skippedRows < reqOffset) {
              skippedRows++;
              continue;
            }
            const lineNum = Number(rawLine.slice(firstColon + 1, secondColon));
            const rowText = rawLine.slice(secondColon + 1);
            items.push({
              path: relPath,
              line: Number.isFinite(lineNum) ? lineNum : 1,
              text: rowText.slice(0, 220),
            });
            if (items.length === 32) break;
          }
          return guidance.attach(
            {
              items,
              skipped: 0,
              nextOffset: items.length === 32 ? reqOffset + items.length : null,
            },
            String(a.path ?? "."),
            "dir",
            active,
          );
        }

        const items = [];
        let skipped = 0;
        let bytes = 0;
        let offset = reqOffset;
        let scanned = 0;
        for await (const entry of entries(
          host,
          root,
          a.path,
          name !== "ls",
          fullAccess,
        )) {
          active.throwIfAborted();
          if (++scanned % 64 === 0) {
            await setImmediate(undefined, { signal: active });
          }
          if (name === "grep") {
            if (entry.folder) continue;
            let text: string;
            try {
              text = (await host.readText(root, entry.path)).content;
            } catch {
              skipped++;
              continue;
            }
            bytes += Buffer.byteLength(text);
            ensure(bytes <= 24_000_000, "Too much text; narrow the directory");
            let line = 0;
            for (const row of text.split(/\r?\n/)) {
              line++;
              const match = row.indexOf(a.query);
              if (match === -1) continue;
              if (offset > 0) {
                offset--;
                continue;
              }
              items.push({
                path: entry.path,
                line,
                text: row.slice(Math.max(0, match - 60), match + 160),
              });
              if (items.length === 32) break;
            }
          } else if (name === "ls" || basename(entry.path).includes(a.query)) {
            if (offset > 0) {
              offset--;
              continue;
            }
            items.push(entry);
          }
          if (items.length === 32) break;
        }
        const result = {
          items,
          skipped,
          nextOffset: items.length === 32 ? reqOffset + items.length : null,
        };
        return guidance.attach(result, String(a.path ?? "."), "dir", active);
      },
      { targets: targetPaths },
    );
  }
  expose(
    "read",
    "Read a text file or image (jpg, png, gif, webp, bmp). Text is paged by line offset and limit.",
    {
      path: file,
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Line number to start reading from (1-indexed)"),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Maximum number of lines to read"),
    },
    async (a, active) => {
      const { host, root } = await open();
      if (host.kind === "local") {
        const target = resolveLocalPath(root, a.path);
        assertLocalPathAccessible(s.home, root, target, canonical(target), {
          fullAccess,
        });
      }
      const env = createWorkspaceEnv(s, workspace, host, root, { fullAccess });
      const result = await runPiRead(a, env, active);
      return guidance.attach(result, a.path, "file", active);
    },
    { targets: (args) => [String(args.path ?? "")] },
  );
  const canWrite =
    (run.capability.workspace === "write" ||
      run.capability.workspace === "shell") &&
    run.mode !== "plan" &&
    run.authority !== "other";
  const canShell =
    run.capability.workspace === "shell" && run.authority !== "other";
  if (canShell)
    processTools(
      expose,
      work,
      run,
      turnSignal,
      open,
      track,
      async (result, command, active) => {
        const match = /(?:^|[;&|]\s*)cd\s+(["']?)([^"'\s;&|]+)\1/.exec(
          command,
        );
        if (!match) return result;
        return guidance.attach(result, match[2], "dir", active);
      },
    );
  expose(
    "workspace_guide",
    "Read workspace instructions and available skills, optionally for a directory and paged by offset.",
    {
      path: folder,
      offset: readOffset(),
    },
    (a, active) => guidance.guide(a.path, a.offset, active),
    { targets: targetPaths },
  );
  expose(
    "workspace_skill",
    "Read an available skill file inside its skill directory, paged by offset.",
    {
      name: z.string().trim().min(1).max(128).describe("Skill name"),
      file: z
        .string()
        .min(1)
        .max(1000)
        .default("SKILL.md")
        .describe("File inside the skill directory"),
      offset: readOffset(),
    },
    (a, active) => guidance.skill(a.name, a.file, a.offset, active),
  );
  if (!canWrite) return;
  async function withWritableEnv<T extends Record<string, unknown>>(
    path: string,
    fn: (env: ReturnType<typeof createWorkspaceEnv>) => Promise<T>,
  ): Promise<T> {
    const { host, root } = await open();
    let trackPath: string | undefined;
    if (host.kind === "local") {
      const target = resolveLocalPath(root, path);
      if (containsPath(root, target)) trackPath = relative(root, target);
    }
    const finish = track && trackPath ? await track(trackPath) : undefined;
    let finished = false;
    try {
      const result = await fn(
        createWorkspaceEnv(s, ws, host, root, { fullAccess }),
      );
      finished = true;
      await finish?.(true);
      return result;
    } finally {
      if (!finished) await finish?.(false);
    }
  }
  const writeApproval = {
    targets: (args: Record<string, unknown>) => [String(args.path ?? "")],
    approval: "修改文件",
  };
  expose(
    "write",
    "Create or overwrite a workspace file. Automatically creates parent directories.",
    { path: file, content: z.string() },
    async (a, active) => {
      const result = await withWritableEnv(a.path, (env) =>
        runPiWrite(a, env, active),
      );
      return guidance.attach(result, a.path, "file", active);
    },
    writeApproval,
  );
  expose(
    "edit",
    "Edit a single file using exact non-overlapping replacements against the original file.",
    {
      path: file,
      edits: z
        .array(
          z
            .object({
              oldText: z
                .string()
                .min(1)
                .describe(
                  "Exact text for one targeted replacement; must be unique in the original file",
                ),
              newText: z.string().describe("Replacement text"),
            })
            .strict(),
        )
        .min(1)
        .describe("One or more non-overlapping targeted replacements"),
    },
    async (a, active) => {
      const result = await withWritableEnv(a.path, (env) =>
        runPiEdit(a, env, active),
      );
      return guidance.attach(result, a.path, "file", active);
    },
    writeApproval,
  );
}
