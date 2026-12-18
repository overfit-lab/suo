import { IANAZone } from "luxon";
import { quietPattern } from "../../autonomy/index.ts";
import { quotaFields, type QuotaKey } from "../../contracts/policies.ts";
import { ensure } from "../../storage/index.ts";
import { validateQuota } from "../budget.ts";
import { backend } from "./backend.ts";
import type { ActionContext } from "./types.ts";

const generalFields = [
  "timezone",
  "theme",
  "name",
  "quiet",
  "learning.mode",
  "agent.default",
  "language",
  "persona",
  "style",
];

function validateSetting(context: ActionContext, key: string, value: unknown) {
  const { core } = context;
  if (Object.hasOwn(quotaFields, key)) {
    validateQuota(key as QuotaKey, value);
    return;
  }
  if (key === "quiet")
    ensure(
      typeof value === "string" && (!value || quietPattern.test(value)),
      "请核对免打扰时段",
    );
  if (key === "proactive") {
    ensure(value === "on" || value === "off", "请选择主动跟进方式");
    return;
  }
  if (key === "search.provider") {
    ensure(
      typeof value === "string" &&
        ["auto", "off", "tavily", "brave", "exa"].includes(value),
      "未知搜索服务",
    );
    return;
  }
  if (key === "web.fetch" || key === "web.browser") {
    ensure(value === "on" || value === "off", "无效开关");
    return;
  }
  const route = /^web\.(.+)\.(search|browser)$/.exec(key);
  if (route) {
    ensure(
      core.runtime.installed().includes(route[1]) &&
        typeof value === "string" &&
        ["native", "suo", "off"].includes(value),
      "无效的助手联网设置",
    );
    return;
  }
  ensure(
    typeof value === "string" && value.length < 160 && generalFields.includes(key),
    "未知设置",
  );
  if (key === "timezone") ensure(IANAZone.isValidZone(value), "时区无效");
  if (key === "learning.mode")
    ensure(
      ["on", "off", "frozen", "review_first"].includes(value),
      "学习模式无效",
    );
  if (key === "agent.default") backend(core, value);
}

export function configAction({ core, args }: ActionContext) {
  const values = args.values as Record<string, unknown>;
  for (const [key, value] of Object.entries(values))
    validateSetting({ core, args } as ActionContext, key, value);
  return core.s.patch("preferences", { values: { ...core.s.prefs(), ...values } });
}
