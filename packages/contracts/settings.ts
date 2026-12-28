import {
  delegationSettings,
  maxWorkers,
  quotaFields,
  workspaceLimits,
  type QuotaKey,
} from "./policies.ts";
import { validateAgentPresets } from "./presets.ts";
import {
  skillTimeoutDefaults,
  skillTimeoutMax,
  skillTimeoutPreferenceKeys,
} from "./skills.ts";
import {
  searchProviderIds,
  searchProviders,
  webRouteIds,
  type WebRoute,
} from "./web.ts";

export const defaultTimezone = "Asia/Shanghai";
export const quietPattern =
  /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

export const effortValues = [
  "",
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "auto",
] as const;
export type EffortLevel = (typeof effortValues)[number];

export const themeIds = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof themeIds)[number];
export const themeLabels: Record<ThemePreference, string> = {
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

export const toneIds = ["natural", "concise"] as const;
export type TonePreference = (typeof toneIds)[number];
export const toneLabels: Record<TonePreference, string> = {
  natural: "自然陪伴",
  concise: "极简专业",
};

export const learningModeIds = [
  "on",
  "review_first",
  "frozen",
  "off",
] as const;
export type LearningMode = (typeof learningModeIds)[number];
export const learningModeLabels: Record<LearningMode, string> = {
  on: "允许学习，自动生效",
  review_first: "先审核，批准后生效",
  frozen: "只使用已学会的技能",
  off: "关闭学习与技能",
};

export const proactiveIds = ["on", "off"] as const;
export type ProactivePreference = (typeof proactiveIds)[number];
export const proactiveLabels: Record<ProactivePreference, string> = {
  on: "开启",
  off: "暂停",
};

export const tellBudgetIds = ["never", "always"] as const;
export type TellBudgetPreference = (typeof tellBudgetIds)[number];
export const tellBudgetLabels: Record<TellBudgetPreference, string> = {
  never: "关闭",
  always: "每次调用",
};

export const searchProviderSettingIds = [
  "auto",
  ...searchProviderIds,
  "off",
] as const;
export const searchProviderSettingLabels: Record<string, string> = {
  auto: "自动选择",
  off: "关闭搜索",
  ...Object.fromEntries(
    searchProviderIds.map((id) => [id, searchProviders[id].label]),
  ),
};

export type PreferenceKind =
  | "text"
  | "timezone"
  | "choice"
  | "duration"
  | "quota"
  | "integer";

export interface PreferenceSpec {
  readonly kind: PreferenceKind;
  readonly defaultValue?: string;
  readonly options?: readonly string[];
  readonly labels?: Readonly<Record<string, string>>;
  readonly min?: number;
  readonly max?: number;
  readonly hint?: string;
  readonly unit?: string;
  readonly page?: "general" | "runs" | "web" | "learning" | "assistant";
}

const text = (defaultValue = "", extra: Partial<PreferenceSpec> = {}) =>
  ({ kind: "text", defaultValue, ...extra }) as const;
const choice = (
  options: readonly string[],
  labels: Readonly<Record<string, string>>,
  defaultValue: string,
  extra: Partial<PreferenceSpec> = {},
) =>
  ({ kind: "choice", options, labels, defaultValue, ...extra }) as const;
const integer = (
  min: number,
  max: number,
  defaultValue = "",
  extra: Partial<PreferenceSpec> = {},
) => ({ kind: "integer", min, max, defaultValue, ...extra }) as const;
const quota = (key: QuotaKey) =>
  ({
    kind: "quota",
    defaultValue: "",
    hint: quotaFields[key].title,
    page: "runs",
  }) as const;

const specs = {
  timezone: {
    kind: "timezone",
    defaultValue: defaultTimezone,
    page: "general",
  },
  theme: choice(themeIds, themeLabels, "system", { page: "general" }),
  name: text("", { page: "general" }),
  language: text("", { page: "general" }),
  persona: text("", { page: "general" }),
  tone: choice(toneIds, toneLabels, "natural", { page: "general" }),
  style: text("", { page: "general" }),
  quiet: text("22:00-08:00", { page: "runs" }),
  approvalTimeoutMinutes: integer(0, 10080, "", { page: "runs", unit: "分钟" }),
  proactive: choice(proactiveIds, proactiveLabels, "on", { page: "runs" }),
  tellBudget: choice(
    tellBudgetIds,
    tellBudgetLabels,
    delegationSettings.tellBudget,
    { page: "runs" },
  ),
  delegationDepth: integer(
    0,
    delegationSettings.maxDepth,
    delegationSettings.depth,
    { page: "runs" },
  ),
  projectWorkers: integer(0, maxWorkers, "", { page: "runs" }),
  "learning.mode": choice(
    learningModeIds,
    learningModeLabels,
    "on",
    { page: "learning" },
  ),
  "agent.default": text("", { page: "assistant" }),
  "agent.model": text("", { page: "assistant" }),
  "agent.effort": choice(effortValues, {}, "", { page: "assistant" }),
  "agent.presets": text("", { page: "assistant" }),
  "agent.utility": text("", { page: "assistant" }),
  "agent.utilityReview": choice(["on", "off"], { on: "开启", off: "关闭" }, "off", {
    page: "assistant",
  }),
  "search.provider": choice(
    searchProviderSettingIds,
    searchProviderSettingLabels,
    "auto",
    { page: "web" },
  ),
  "web.fetch": choice(["on", "off"], { on: "开启", off: "关闭" }, "on", {
    page: "web",
  }),
  "web.browser": choice(["on", "off"], { on: "开启", off: "关闭" }, "on", {
    page: "web",
  }),
  "web.localAllowlist": text("", { page: "web" }),
  [skillTimeoutPreferenceKeys.program]: integer(
    1,
    skillTimeoutMax,
    String(skillTimeoutDefaults.program),
    { page: "learning", unit: "秒" },
  ),
  [skillTimeoutPreferenceKeys.test]: integer(
    1,
    skillTimeoutMax,
    String(skillTimeoutDefaults.test),
    { page: "learning", unit: "秒" },
  ),
  [skillTimeoutPreferenceKeys.check]: integer(
    1,
    skillTimeoutMax,
    String(skillTimeoutDefaults.check),
    { page: "learning", unit: "秒" },
  ),
} satisfies Record<string, PreferenceSpec>;

const quotaSpecs = Object.fromEntries(
  Object.entries(quotaFields).map(([key]) => [key, quota(key as QuotaKey)]),
) as Record<QuotaKey, PreferenceSpec>;

export type PreferenceKey =
  | keyof typeof specs
  | QuotaKey
  | `web.${string}.search`;

export const preferenceSpecs: Readonly<
  Record<string, PreferenceSpec>
> = {
  ...specs,
  ...quotaSpecs,
};

export const preferenceKeys = Object.keys(preferenceSpecs);

export function preferenceDefaults(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(preferenceSpecs).flatMap(([key, spec]) =>
      spec.defaultValue === undefined ? [] : [[key, spec.defaultValue]],
    ),
  );
}

/** Values applied when restoring a backup: revoke model/channel authorization. */
export function restoredPreferences(): Record<string, string> {
  return {
    "agent.default": "",
    "agent.model": "",
    "agent.effort": "",
    "agent.presets": "",
    "agent.utility": "",
    "agent.utilityReview": "off",
    "learning.mode": "frozen",
    "qq.enabled": "off",
    "weixin.enabled": "off",
    "email.enabled": "false",
    "web.localAllowlist": "",
  };
}

export function mergePreferenceDefaults(
  stored: Record<string, unknown>,
): Record<string, string> {
  const values = preferenceDefaults();
  for (const [key, value] of Object.entries(stored))
    values[key] = typeof value === "string" ? value : String(value);
  return values;
}

export function quotaError(key: QuotaKey, value: unknown): string | null {
  const cost = key === "cost";
  if (typeof value !== "string")
    return `请为「${quotaFields[key].title}」填写有效${cost ? "金额" : "整数"}，或留空。`;
  if (value === "") return null;
  if (!cost && !/^\d+$/.test(value))
    return `请为「${quotaFields[key].title}」填写有效整数，或留空。`;
  if (cost && !/^\d+(\.\d+)?$/.test(value))
    return `请为「${quotaFields[key].title}」填写有效金额，或留空。`;
  if (!Number.isFinite(Number(value)))
    return `请为「${quotaFields[key].title}」填写有效${cost ? "金额" : "整数"}，或留空。`;
  if (!cost && !Number.isSafeInteger(Number(value)))
    return `请为「${quotaFields[key].title}」填写有效整数，或留空。`;
  return null;
}

export interface PreferenceValidationContext {
  installedBackends?: () => readonly string[];
  availableModels?: () => readonly string[];
}

export function preferenceError(
  key: string,
  rawValue: unknown,
  context: PreferenceValidationContext = {},
): string | null {
  if (typeof rawValue !== "string") return "设置值必须是文本";
  const value = rawValue;
  const maxLength =
    key === "agent.presets"
      ? 16000
      : key === "persona" || key === "style"
        ? 2000
        : key === "web.localAllowlist"
          ? 1000
          : key.startsWith("agent.")
            ? 300
            : 160;
  if (value.length > maxLength) return "设置值过长";

  const webRoute = /^web\.(.+)\.(search|browser)$/.exec(key);
  if (webRoute) {
    const backend = webRoute[1];
    const installed = context.installedBackends?.() ?? [];
    if (!installed.includes(backend)) return "无效的助手联网设置";
    if (!(webRouteIds as readonly string[]).includes(value))
      return "无效的助手联网设置";
    return null;
  }

  const spec = preferenceSpecs[key];
  if (!spec) return "未知设置";

  switch (spec.kind) {
    case "text": {
      if (key === "quiet" && value && !quietPattern.test(value))
        return "请核对免打扰时段";
      if (key === "agent.default" && value) {
        const known =
          (context.installedBackends?.() ?? []).includes(value) ||
          (context.availableModels?.() ?? []).includes(value);
        if (!known) return "找不到所选助手，请刷新助手列表";
      }
      if (key === "agent.presets" && value) {
        return validateAgentPresets(value, context);
      }
      if (key === "agent.utility" && value) {
        const known = (context.availableModels?.() ?? []).includes(value);
        if (!known) return "找不到所选工具模型，请检查模型服务配置";
      }
      return null;
    }
    case "timezone": {
      if (!value) return "时区无效";
      if (value !== "UTC") {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: value });
        } catch {
          return "时区无效";
        }
      }
      return null;
    }
    case "choice": {
      if (!spec.options?.includes(value)) {
        if (key === "learning.mode") return "学习模式无效";
        if (key === "search.provider") return "未知搜索服务";
        if (key === "agent.effort") return "思考强度无效";
        if (key === "proactive") return "请选择主动跟进方式";
        if (key === "tellBudget") return "请选择剩余额度提示方式";
        if (
          key === "web.fetch" ||
          key === "web.browser" ||
          key === "agent.utilityReview"
        )
          return "无效开关";
        return "无效选项";
      }
      return null;
    }
    case "duration": {
      if (value === "") return null;
      const number = Number(value);
      if (
        !/^\d+$/.test(value) ||
        !Number.isInteger(number) ||
        number < (spec.min ?? 1) ||
        number > (spec.max ?? Number.MAX_SAFE_INTEGER)
      )
        return `请填写 ${spec.min ?? 1} 至 ${spec.max} 秒的整数`;
      return null;
    }
    case "quota":
      return quotaError(key as QuotaKey, value);
    case "integer": {
      if (value === "") return null;
      const min = spec.min ?? 0,
        max = spec.max ?? Number.MAX_SAFE_INTEGER;
      const number = Number(value);
      if (
        !/^\d+$/.test(value) ||
        !Number.isInteger(number) ||
        number < min ||
        number > max
      )
        return `请填写 ${min} 至 ${max}${spec.unit ? " " + spec.unit : ""} 的整数`;
      return null;
    }
  }
}

export function prefValue(
  preferences: Record<string, string>,
  key: string,
): string {
  return preferences[key] ?? preferenceSpecs[key]?.defaultValue ?? "";
}

export function webRoute(
  preferences: Record<string, string>,
  backend: string,
  kind: "search" | "browser",
): WebRoute {
  const value = preferences[`web.${backend}.${kind}`];
  return (webRouteIds as readonly string[]).includes(value ?? "")
    ? (value as WebRoute)
    : "native";
}

export function optionsForPreference(key: string) {
  const spec = preferenceSpecs[key];
  if (!spec?.options) return [];
  return spec.options.map((value) => ({
    value,
    label: spec.labels?.[value] ?? value,
  }));
}

export { delegationSettings, quotaFields, workspaceLimits };
export type { QuotaKey };
