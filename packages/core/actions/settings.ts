import { IANAZone } from "luxon";
import { quietPattern } from "../../autonomy/index.ts";
import {
  delegationSettings,
  maxWorkers,
  workspaceLimits,
  quotaFields,
  type QuotaKey,
} from "../../contracts/policies.ts";
import {
  skillTimeoutMax,
  skillTimeoutPreferenceKeys,
} from "../../contracts/skills.ts";
import { ensure } from "../../storage/index.ts";
import { effortValues } from "../../context/modelSettings.ts";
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
  "agent.model",
  "agent.effort",
  "agent.worker",
  "agent.workerModel",
  "agent.workerEffort",
  "language",
  "persona",
  "style",
  ...Object.values(skillTimeoutPreferenceKeys),
];

function validateSetting(context: ActionContext, key: string, value: unknown) {
  const { core } = context;
  if (Object.hasOwn(quotaFields, key)) {
    validateQuota(key as QuotaKey, value);
    return;
  }
  if (key === "tellBudget") {
    ensure(value === "always" || value === "never", "请选择剩余额度提示方式");
    return;
  }
  if (key === "delegationDepth" || Object.hasOwn(workspaceLimits, key)) {
    const max =
      key === "delegationDepth" ? delegationSettings.maxDepth : maxWorkers;
    ensure(
      typeof value === "string" &&
        (value === "" || (/^\d+$/.test(value) && Number(value) <= max)),
      `请填写 0 至 ${max} 的整数`,
    );
    return;
  }
  if (Object.values(skillTimeoutPreferenceKeys).includes(key)) {
    ensure(
      typeof value === "string" &&
        (value === "" ||
          (/^\d+$/.test(value) &&
            Number(value) >= 1 &&
            Number(value) <= skillTimeoutMax)),
      `请填写 1 至 ${skillTimeoutMax} 秒的整数`,
    );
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
    typeof value === "string" &&
      value.length < 160 &&
      generalFields.includes(key),
    "未知设置",
  );
  if (key === "timezone") ensure(IANAZone.isValidZone(value), "时区无效");
  if (key === "learning.mode")
    ensure(
      ["on", "off", "frozen", "review_first"].includes(value),
      "学习模式无效",
    );
  if (key === "agent.default") backend(core, value);
  if (key === "agent.worker" && value) backend(core, value);
  if (key === "agent.effort" || key === "agent.workerEffort")
    ensure(
      (effortValues as readonly string[]).includes(value),
      "思考强度无效",
    );
}

export function configAction(context: ActionContext) {
  const { core, args } = context;
  const changes = args.values as Record<string, unknown>;
  for (const [key, value] of Object.entries(changes))
    validateSetting(context, key, value);
  const values = { ...core.s.prefs(), ...changes };
  const updated = core.s.patch("preferences", { values });
  if (Object.keys(changes).some((key) => Object.hasOwn(workspaceLimits, key)))
    core.scheduleDrain();
  return updated;
}
