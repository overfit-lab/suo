import { dirname, isAbsolute, posix, relative, sep } from "node:path";
import { z } from "zod";
import {
  instructions,
  type InstructionSource,
} from "../context/instructions.ts";
import {
  globalSkillSources,
  workspaceSkills,
} from "../context/workspaceSkills.ts";
import { localHost } from "../host/local.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { checkRelative, resolveLocalPath } from "../host/paths.ts";
import type { Workspace } from "../permissions/directories.ts";
import { verifyWorkspace, workspaceContext } from "../permissions/projects.ts";
import { shellTargets } from "../permissions/shell.ts";
import type { Store } from "../storage/index.ts";
import type { Tools, Expose } from "./index.ts";
import { textPage } from "./pages.ts";
import { readOffset } from "./fields.ts";

function directories(folder: string) {
  const parts = checkRelative(folder);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

function touched(
  name: string,
  args: { path?: string; command?: string },
  root: string,
) {
  if (name === "bash" && args.command) {
    const targets = new Set(
      shellTargets(args.command, root).map(({ path }) => path),
    );
    return [...targets].slice(0, 32).flatMap((path) => {
      const folder = relative(root, path).split(sep).join("/");
      if (!folder || folder.length > 1000) return [];
      try {
        return directories(folder);
      } catch {
        return [];
      }
    });
  }
  if (!args.path) return [];
  const raw =
    args.path.startsWith("~/") || args.path === "~" || isAbsolute(args.path)
      ? relative(
          root,
          ["ls", "grep", "find"].includes(name)
            ? resolveLocalPath(root, args.path)
            : dirname(resolveLocalPath(root, args.path)),
        )
          .split(sep)
          .join("/")
      : ["ls", "grep", "find"].includes(name)
        ? args.path
        : posix.dirname(args.path);
  if (!raw || raw === "." || raw.startsWith("..") || isAbsolute(raw)) return [];
  try {
    return directories(raw);
  } catch {
    return [];
  }
}

function guideText(rules: string, index: string) {
  return [
    rules && `Workspace instructions\n${rules}`,
    index && `Workspace skills\n${index}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Per mount, never per chat. A grant change drops both the skill lookup table
// and the directories already visited by this model.
function createGuide(
  store: Store,
  chat: string,
  workspace: Workspace,
  signal: AbortSignal,
  expose: Expose,
) {
  const seen = new Set<string>();
  const verify = () => {
    signal.throwIfAborted();
    verifyWorkspace(store, chat, workspace);
  };
  const open = async () => {
    signal.throwIfAborted();
    return openWorkspaceHost(store, workspace, chat);
  };
  const extras = globalSkillSources(store.home);
  let catalog: ReturnType<typeof workspaceSkills> | undefined;
  const skills = (source: InstructionSource) =>
    (catalog ??= workspaceSkills(source, signal, extras));
  async function guide(path = ".") {
    const source = await open();
    const [rules, { index }] = await Promise.all([
      instructions(source, [".", ...directories(path)], signal),
      skills(source),
    ]);
    verify();
    return guideText(rules, index);
  }
  const offset = readOffset();
  expose(
    "workspace_guide",
    "Read current workspace instructions and skill index. Set path to a directory to include its nested instructions before editing.",
    {
      path: z.string().min(1).max(1000).default("."),
      offset,
    },
    async (args) => textPage(await guide(args.path), args.offset, 12000),
    { read: true },
  );
  expose(
    "workspace_skill",
    "Read a listed skill's SKILL.md or a file relative to its skill directory (workspace or global). Follow nextOffset for more.",
    {
      name: z.string().min(1).max(64),
      file: z.string().min(1).max(1000).optional(),
      offset,
    },
    async (args) => {
      const source = await open();
      const catalog = await skills(source);
      const text = await catalog.read(source, args.name, args.file);
      verify();
      return textPage(text, args.offset, 12000);
    },
    { read: true },
  );
  const scoped: Expose = (name, description, shape, fn, policy) => {
    expose(
      name,
      description,
      shape,
      async (args, active, grant) => {
        const result = await fn(args, active, grant);
        const paths = new Set(touched(name, args, workspace.directory));
        const fresh = [...paths].filter((path) => !seen.has(path)).slice(0, 32);
        if (!fresh.length) return result;
        fresh.forEach((folder) => seen.add(folder));
        const rules = await instructions(await open(), fresh, signal);
        verify();
        return withGuide(result, guideText(rules, ""));
      },
      policy,
    );
  };
  return { scoped, workspace, guide, reset: () => seen.clear() };
}

const mounts = new WeakMap<Tools, ReturnType<typeof createGuide>>();
export function mountGuide(
  tools: Tools,
  ...args: Parameters<typeof createGuide>
) {
  const mount = createGuide(...args);
  mounts.set(tools, mount);
  return mount;
}
export function resetNestedInstructions(tools: Tools) {
  mounts.get(tools)?.reset();
}
// An external assistant can keep tool results in its private transcript.
// A switched workspace's instructions must stay within the approved turn.
export function sameMount(tools: Tools) {
  const initial = mounts.get(tools);
  return () => mounts.get(tools) === initial;
}
export function withGuide<T extends object>(output: T, guide: string) {
  if (!guide) return output;
  const moreInstructions =
    "Read the full instructions and skill index with the workspace guide tool for this directory.";
  const page = textPage(guide, 0, 12000, { ...output, moreInstructions });
  return {
    workspaceGuide: page.text,
    ...(page.nextOffset !== null && { moreInstructions }),
    ...output,
  };
}

export async function turnWorkspace(
  store: Store,
  tools: Tools,
  signal: AbortSignal,
) {
  const mount = mounts.get(tools);
  if (!mount) return {};
  const [personal, guide] = await Promise.all([
    instructions({ host: localHost, root: store.home }, ["."], signal, true),
    mount.guide(),
  ]);
  signal.throwIfAborted();
  return {
    userInstructions: personal || undefined,
    workspace: {
      ...workspaceContext(store, mount.workspace),
      guide: guide || undefined,
    },
  };
}
