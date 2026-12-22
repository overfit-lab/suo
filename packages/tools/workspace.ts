import { fileTracker, type Track } from "../policy/snapshots.ts";
import { credentialPath } from "../policy/effects.ts";
import { processTools } from "./process.ts";
import { createWorkspaceEnv } from "../host/env.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { locate, resolveLocalPath } from "../host/paths.ts";
import { canonical, containsPath } from "../workspaces/paths.ts";
import type { Host } from "../host/types.ts";
import { isAbsolute, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { ensure } from "../storage/index.ts";
import type { Life } from "../core/life.ts";
import type { RunContext } from "../contracts/run.ts";
import type { WorkspaceRef } from "../workspaces/types.ts";
import type { Expose } from "./index.ts";
import { filePath, readOffset } from "./fields.ts";
import { runPiEdit, runPiRead, runPiWrite } from "./piCoding.ts";
import { WorkspaceGuidance } from "./workspaceGuidance.ts";

const file = filePath;
const folder = file.default(".");

function resolved(root: string, path: string, remote = false) {
  if (!remote) return resolveLocalPath(root, path);
  if (path === ".") return root;
  if (path.startsWith("/")) return path;
  return root.replace(/\/+$/, "") + "/" + path;
}

async function* entries(
  host: Host,
  root: string,
  path: string,
  deep: boolean,
): AsyncGenerator<{ path: string; folder: boolean }> {
  const local = host.kind === "local";
  const initial = local
    ? path === "."
      ? "."
      : path.startsWith("~/") || path === "~" || isAbsolute(path)
        ? resolveLocalPath(root, path)
        : path
    : path;
  const queue = [initial];
  let budget = 5000;
  while (queue.length) {
    const dir = queue.shift()!;
    if (!local) await locate(host, root, dir);
    for (const item of await host.readdir(root, dir)) {
      ensure(--budget >= 0, "Directory is too large; narrow the search");
      if (
        !local &&
        (/^(?:\.|id_(?:rsa|ed25519|ecdsa)(?:\.|$)|credentials(?:\.|$)|secrets?(?:\.|$))/i.test(item.name) ||
          /[\\:\x00-\x1f]|[. ]$/.test(item.name))
      )
        continue;
      const child =
        dir === "."
          ? item.name
          : isAbsolute(dir)
            ? join(dir, item.name)
            : dir + "/" + item.name;
      if (credentialPath(child)) continue;
      if (
        deep &&
        item.folder &&
        item.name !== "node_modules" &&
        item.name !== ".git"
      )
        queue.push(child);
      yield { path: child, folder: item.folder };
    }
  }
}

export function workspaceTools(
  expose: Expose,
  work: Life,
  run: RunContext,
) {
  const workspace = run.workspace;
  if (!workspace) return;
  const ws: WorkspaceRef = workspace;
  const { s } = work;
  const conversationId = run.conversationId ?? "main";
  const track =
    run.role === "primary" && run.messageId
      ? fileTracker(s, conversationId, run.messageId, workspace)
      : undefined;
  const open = async () =>
    openWorkspaceHost(s, workspace, conversationId);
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
        find: "Find files by name under path; skips node_modules.",
        grep: "Search UTF-8 files for literal text and return lines; skips node_modules.",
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
        let { host, root } = await open();
        const items = [];
        let skipped = 0;
        let bytes = 0;
        let offset = Number(a.offset ?? 0);
        let scanned = 0;
        for await (const entry of entries(host, root, a.path, name !== "ls")) {
          active.throwIfAborted();
          if (++scanned % 32 === 0) {
            await setImmediate(undefined, { signal: active });
            ({ host, root } = await open());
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
          } else if (
            name === "ls" ||
            entry.path.split("/").at(-1)!.includes(a.query)
          ) {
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
          nextOffset: items.length === 32 ? Number(a.offset ?? 0) + items.length : null,
        };
        return guidance.attach(result, String(a.path ?? "."), "dir", active);
      },
      { read: true, targets: targetPaths },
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
        ensure(!credentialPath(target), "Credentials are not accessible", 403);
        const real = canonical(target);
        ensure(!credentialPath(real), "Credentials are not accessible", 403);
        ensure(
          !containsPath(canonical(s.home), real) ||
            containsPath(canonical(root), real),
          "Private assistant data is not accessible",
          403,
        );
        ensure(
          !["/etc", "/proc", "/sys", "/dev", "/root"].some((dir) =>
            containsPath(canonical(dir), real),
          ),
          "System files are not accessible",
          403,
        );
        if (containsPath(root, target))
          ensure(
            containsPath(canonical(root), real),
            "Only files inside the active workspace are accessible",
            403,
          );
      }
      const env = createWorkspaceEnv(s, workspace, host, root);
      const result = await runPiRead(a, env, active);
      return guidance.attach(result, a.path, "file", active);
    },
    {
      read: true,
      targets: (args) => [String(args.path ?? "")],
      effect: "read",
    },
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
  else if (run.capability.workspace === "read" || canWrite) {
    // File tools are registered below and no shell is exposed.
  }
  expose(
    "workspace_guide",
    "Read workspace instructions and available skills, optionally for a directory and paged by offset.",
    {
      path: folder,
      offset: readOffset(),
    },
    (a, active) => guidance.guide(a.path, a.offset, active),
    { read: true, targets: targetPaths },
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
    { read: true },
  );
  if (!canWrite) return;
  async function withWritableEnv<T>(
    path: string,
    fn: (env: ReturnType<typeof createWorkspaceEnv>) => Promise<T>,
  ): Promise<T> {
    const { host, root } = await open();
    let trackPath: string | undefined;
    if (host.kind === "local") {
      const target = resolveLocalPath(root, path);
      if (target.startsWith(root.replace(/[\\/]+$/, "") + "/"))
        trackPath = relative(root, target);
      else if (target === root) trackPath = undefined;
    }
    const finish = track && trackPath ? track(trackPath) : undefined;
    let completed = false;
    try {
      const result = await fn(
        createWorkspaceEnv(s, ws, host, root),
      );
      completed = true;
      return result;
    } finally {
      finish?.(completed);
    }
  }
  const writeApproval = {
    targets: (args: Record<string, unknown>) => [String(args.path ?? "")],
    effect: (args: Record<string, unknown>) => {
      const path = typeof args.path === "string" ? args.path : "";
      const target = resolved(workspace.root, path, !!workspace.ssh);
      return credentialPath(target) ? ("credentials" as const) : ("change" as const);
    },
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
