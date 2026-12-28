import { z } from "zod";
import { permissionValues } from "./permissions.ts";

export const presetEffortValues = ["", "low", "medium", "high"] as const;

export const agentPresetSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(48)
      .regex(/^[a-zA-Z0-9_-]+$/, "预设标识仅支持字母、数字、连字符和下划线"),
    name: z.string().trim().min(1).max(40),
    summary: z.string().trim().min(1).max(200),
    backend: z.string().trim().max(180).default(""),
    model: z.string().trim().max(300).optional(),
    effort: z.enum(presetEffortValues).optional(),
    permission: z.enum(permissionValues).optional(),
  })
  .strict();

export type AgentPreset = z.infer<typeof agentPresetSchema>;

const presetsArraySchema = z.array(agentPresetSchema).max(20);

const BUILT_IN_PRESETS: readonly AgentPreset[] = [
  {
    id: "fast",
    name: "快速检索",
    summary: "快速查资料、翻代码库、轻量整理与总结",
    backend: "",
    effort: "low",
  },
  {
    id: "coding",
    name: "主力编码",
    summary: "修改代码、修复问题、编写与运行测试等开发任务",
    backend: "",
    effort: "medium",
  },
  {
    id: "deep",
    name: "深度推理",
    summary: "架构设计、复杂问题排查、多步规划与独立审查",
    backend: "",
    effort: "high",
  },
];

export function defaultAgentPresets(): AgentPreset[] {
  return BUILT_IN_PRESETS.map((preset) => ({ ...preset }));
}

export function serializeAgentPresets(presets: readonly AgentPreset[]): string {
  return JSON.stringify(presets);
}

export function parseAgentPresets(raw?: string): AgentPreset[] {
  if (!raw || !raw.trim()) return defaultAgentPresets();
  try {
    const parsed = presetsArraySchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return defaultAgentPresets();
    return parsed.data;
  } catch {
    return defaultAgentPresets();
  }
}

export function findAgentPreset(
  presets: readonly AgentPreset[],
  ref?: string,
): AgentPreset | undefined {
  const query = ref?.trim().toLowerCase();
  if (!query) return undefined;
  return presets.find(
    (item) =>
      item.id.toLowerCase() === query || item.name.toLowerCase() === query,
  );
}

export function validateAgentPresets(
  raw: string,
  context: {
    installedBackends?: () => readonly string[];
    availableModels?: () => readonly string[];
  } = {},
): string | null {
  if (!raw.trim()) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return "执行预设格式无效";
  }
  const parsed = presetsArraySchema.safeParse(decoded);
  if (!parsed.success) return "请检查执行预设的必填字段";
  const seen = new Set<string>();
  const knownBackends = new Set([
    ...(context.installedBackends?.() ?? []),
    ...(context.availableModels?.() ?? []),
  ]);
  for (const preset of parsed.data) {
    const key = preset.id.toLowerCase();
    if (seen.has(key)) return `预设标识「${preset.id}」重复`;
    seen.add(key);
    if (
      preset.backend &&
      knownBackends.size > 0 &&
      !knownBackends.has(preset.backend)
    ) {
      return `预设「${preset.name}」所选助手不可用，请刷新助手列表`;
    }
  }
  return null;
}

export function formatPresetsPrompt(presets: readonly AgentPreset[]): string {
  if (!presets.length) return "";
  const lines = presets.map(
    (preset) => `- ${preset.id}（${preset.name}）：${preset.summary}`,
  );
  return `Available execution presets for spawn_session (pass preset="<id>" to match task complexity):\n${lines.join("\n")}`;
}
