export type Transport = "pi" | "acp";

export interface ParsedBackend {
  readonly raw: string;
  readonly transport: Transport;
  readonly provider?: string;
  readonly model?: string;
}

export interface RuntimeCapabilities {
  readonly localTools: boolean;
  readonly audited: boolean;
  readonly steer: boolean;
  readonly background: boolean;
}

/** 解析助手标识：`pi/<provider>/<model>` 使用内置运行时，其余使用外部助手。 */
export function parseBackend(name: string): ParsedBackend {
  if (!name) return { raw: name, transport: "pi" };
  if (!name.startsWith("pi/")) {
    return { raw: name, transport: "acp", provider: name };
  }
  const [, provider = "", ...path] = name.split("/");
  const model = path.join("/");
  return {
    raw: name,
    transport: "pi",
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
  };
}

export function transportOf(name: string): Transport {
  return parseBackend(name).transport;
}

export function formatPiBackend(provider: string, model: string) {
  return `pi/${provider}/${model}`;
}

export const providerPresets = [
  { id: "openai", env: "OPENAI_API_KEY" },
  { id: "anthropic", env: "ANTHROPIC_API_KEY" },
  { id: "google", env: "GEMINI_API_KEY" },
  { id: "deepseek", env: "DEEPSEEK_API_KEY" },
  { id: "opencode-go", env: "OPENCODE_API_KEY" },
  { id: "openrouter", env: "OPENROUTER_API_KEY" },
  { id: "xai", env: "XAI_API_KEY" },
  { id: "moonshotai-cn", env: "MOONSHOT_API_KEY" },
  { id: "minimax-cn", env: "MINIMAX_CN_API_KEY" },
  { id: "zai", env: "ZAI_API_KEY" },
  { id: "mistral", env: "MISTRAL_API_KEY" },
  { id: "groq", env: "GROQ_API_KEY" },
] as const;

export type ProviderPresetId = (typeof providerPresets)[number]["id"];

export const providerPresetEnv: Readonly<Record<ProviderPresetId, string>> =
  Object.fromEntries(
    providerPresets.map(({ id, env }) => [id, env]),
  ) as Record<ProviderPresetId, string>;
