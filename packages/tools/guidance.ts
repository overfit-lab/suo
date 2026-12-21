import { dirname, isAbsolute, posix, relative, sep } from "node:path";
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

function createGuide(
  store: Store,
  chat: string,
  workspace: Workspace,
  signal: AbortSignal,
  localAcp: boolean,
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
      localAcp
        ? Promise.resolve("")
        : instructions(source, [".", ...directories(path)], signal),
      skills(source),
    ]);
    verify();
    return {
      rules: rules ? `Workspace instructions\n${rules}` : "",
      skills: index,
    };
  }

  return {
    workspace,
    guide,
    reset: () => seen.clear(),
    wrap(expose: Expose): Expose {
      return (name, description, shape, fn, policy) =>
        expose(
          name,
          description,
          shape,
          async (args, active, grant) => {
            const result = await fn(args, active, grant);
            const paths = new Set(touched(name, args, workspace.directory));
            const fresh = [...paths]
              .filter((path) => !seen.has(path))
              .slice(0, 32);
            if (!fresh.length) return result;
            fresh.forEach((folder) => seen.add(folder));
            const rules = await instructions(await open(), fresh, signal);
            verify();
            return withGuide(
              result,
              rules ? `Workspace instructions\n${rules}` : "",
            );
          },
          policy,
        );
    },
  };
}

const mounts = new WeakMap<Tools, ReturnType<typeof createGuide>>();
export function mountGuide(
  tools: Tools,
  store: Store,
  chat: string,
  workspace: Workspace,
  signal: AbortSignal,
  localAcp: boolean,
) {
  const mount = createGuide(store, chat, workspace, signal, localAcp);
  mounts.set(tools, mount);
  return mount;
}
export function resetNestedInstructions(tools: Tools) {
  mounts.get(tools)?.reset();
}
export function sameMount(tools: Tools) {
  const initial = mounts.get(tools);
  return () => mounts.get(tools) === initial;
}
export function withGuide<T extends object>(output: T, guide: string) {
  if (!guide) return output;
  const page = textPage(guide, 0, 12000, output);
  return {
    workspaceGuide: page.text,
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
  const [personal, { rules, skills }] = await Promise.all([
    instructions({ host: localHost, root: store.home }, ["."], signal, true),
    mount.guide(),
  ]);
  signal.throwIfAborted();
  return {
    userInstructions: personal || undefined,
    workspace: {
      ...workspaceContext(store, mount.workspace),
      guide: rules || undefined,
      skills: skills || undefined,
    },
  };
}
