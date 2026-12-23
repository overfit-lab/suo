import type { RuntimeCapabilities } from "../contracts/models.ts";
import type { WebRoute } from "../contracts/web.ts";
import { backendLabels } from "../contracts/labels.ts";

export interface AdapterWebPolicy {
  readonly search: WebRoute;
  readonly browser: WebRoute;
  readonly fetch: boolean;
}

export interface AdapterSetupContext {
  readonly web: AdapterWebPolicy;
  readonly remote: boolean;
}

export interface AdapterMetaContext extends AdapterSetupContext {
  readonly disabled: readonly string[];
}

export interface AdapterLaunch {
  readonly executable: string;
  readonly args: readonly string[];
}

export interface AdapterPermissionMapping {
  readonly categories: readonly string[];
  readonly readOnlyModes: readonly string[];
  readonly defaultModes: readonly string[];
}

export interface AdapterDescriptor {
  readonly id: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly fallback?: AdapterLaunch;
  readonly aliases?: readonly string[];
  readonly capabilities?: Partial<RuntimeCapabilities>;
  readonly env?: (context: AdapterSetupContext) => Record<string, string>;
  readonly meta?: (context: AdapterMetaContext) => Record<string, unknown> | undefined;
  readonly nativeTools?: readonly string[];
  readonly webTools?: { readonly search?: string; readonly browser?: string };
  readonly disabledTools?: (context: AdapterSetupContext) => readonly string[];
  readonly permission?: AdapterPermissionMapping;
  readonly resume?: boolean;
  readonly display?: { readonly label: string };
}

export const defaultPermissionMapping: AdapterPermissionMapping = {
  categories: ["mode", "permission_mode"],
  readOnlyModes: ["read-only", "plan"],
  defaultModes: ["default", "ask", "read-only", "plan"],
};

const defaultNativeFileTools = [
  "Bash",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "Read",
  "Glob",
  "Grep",
  "LS",
] as const;

const display = (id: string) => ({ label: backendLabels[id] ?? id });

function launch(executable: string, ...args: string[]): AdapterLaunch {
  return { executable, args };
}

function adapter(
  id: string,
  executable: string,
  args: readonly string[],
  extra: Partial<
    Omit<AdapterDescriptor, "id" | "executable" | "args" | "display">
  > = {},
): AdapterDescriptor {
  return { id, executable, args, display: display(id), ...extra };
}

const descriptors: readonly AdapterDescriptor[] = [
  adapter("gemini", "gemini", ["--acp"]),
  adapter("opencode", "opencode", ["acp"]),
  adapter("cursor", "cursor-agent", ["acp"]),
  adapter("antigravity", "agy", ["acp"], {
    fallback: launch("antigravity", "acp", "--process-per-session"),
  }),
  adapter("copilot", "copilot", ["--acp"]),
  adapter("qwen", "qwen", ["--acp"]),
  adapter("kiro", "kiro-cli", ["acp"]),
  adapter("kimi", "kimi", ["acp"]),
  adapter("grok", "grok", ["agent", "stdio"]),
  adapter("goose", "goose", ["acp"]),
  adapter("cline", "cline", ["--acp"]),
  adapter("kilo", "kilo", ["acp"]),
  adapter("codex", "codex-acp", [], {
    env: ({ web }) => {
      const env: Record<string, string> = {};
      if (web.search !== "native")
        env.CODEX_CONFIG = JSON.stringify({ web_search: "disabled" });
      return env;
    },
  }),
  adapter("claude", "claude-agent-acp", [], {
    aliases: ["claude-acp"],
    meta: ({ disabled }) =>
      disabled.length
        ? { claudeCode: { options: { disallowedTools: [...disabled] } } }
        : undefined,
  }),
];

const byId: Record<string, AdapterDescriptor> = Object.fromEntries(
  descriptors.map((entry) => [entry.id, entry]),
);
const generic = new Map<string, AdapterDescriptor>();

export const adapterDescriptors = descriptors;

export function adapterDescriptor(id: string): AdapterDescriptor {
  const known = Object.hasOwn(byId, id) ? byId[id] : undefined;
  if (known) return known;
  let entry = generic.get(id);
  if (!entry) {
    entry = adapter(id, id, []);
    generic.set(id, entry);
  }
  return entry;
}

/** 把发现结果反向解析为描述符 id（例如 codex-acp → codex）。 */
export function adapterIdForExecutable(name: string): string | undefined {
  for (const entry of descriptors) {
    if (entry.executable === name || entry.aliases?.includes(name)) return entry.id;
  }
  return undefined;
}

export function adapterDisabledTools(
  descriptor: AdapterDescriptor,
  context: AdapterSetupContext,
): string[] {
  const tools: string[] = [];
  if (context.web.search !== "native")
    tools.push(descriptor.webTools?.search ?? "WebSearch");
  if (context.web.browser !== "native")
    tools.push(descriptor.webTools?.browser ?? "WebFetch");
  if (context.remote)
    tools.push(...(descriptor.nativeTools ?? defaultNativeFileTools));
  tools.push(...(descriptor.disabledTools?.(context) ?? []));
  return [...new Set(tools)];
}

export function adapterEnvironment(
  descriptor: AdapterDescriptor,
  context: AdapterSetupContext,
): Record<string, string> {
  return descriptor.env?.(context) ?? {};
}

export function adapterMeta(
  descriptor: AdapterDescriptor,
  context: AdapterMetaContext,
): Record<string, unknown> | undefined {
  return descriptor.meta?.(context);
}

export function adapterPermission(
  descriptor: AdapterDescriptor,
): AdapterPermissionMapping {
  return descriptor.permission ?? defaultPermissionMapping;
}
