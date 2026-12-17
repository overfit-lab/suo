import { ensure } from "../storage/index.ts";

export type Selection = {
  model?: string | null;
  effort?: string | null;
  permission?: string | null;
};
type Choice = { value: string; name: string; description?: string | null };
type Group = { currentValue: string; options: Choice[] };
export type Controls = Partial<Record<keyof Selection, Group>>;
type Config = {
  id: string;
  category?: string | null;
  type: string;
  currentValue: string;
  options: (Choice | { options: Choice[] })[];
};
type LegacyChoice = ({ id: string } | { modelId: string }) & {
  name: string;
  description?: string;
};
export type Session = {
  sessionId: string;
  configOptions?: Config[];
  modes?: { currentModeId: string; availableModes: LegacyChoice[] };
  models?: { currentModelId: string; availableModels: LegacyChoice[] };
};
const categories = {
  model: ["model"],
  effort: ["thought_level", "reasoning_effort", "effort", "reasoning"],
  permission: ["mode", "permission_mode"],
};
function resolve(session: Session, key: keyof Selection) {
  const config = session.configOptions?.find(
    (option) =>
      option.type === "select" &&
      categories[key].includes(
        (option.category || option.id).replaceAll("-", "_"),
      ),
  );
  if (config)
    return {
      id: config.id,
      group: {
        currentValue: config.currentValue,
        options: config.options.flatMap((entry) =>
          "options" in entry ? entry.options : [entry],
        ),
      },
    };
  const legacy =
    key === "model"
      ? session.models
      : key === "permission"
        ? session.modes
        : undefined;
  if (!legacy) return;
  const currentValue =
    "currentModeId" in legacy ? legacy.currentModeId : legacy.currentModelId;
  const choices =
    "availableModes" in legacy ? legacy.availableModes : legacy.availableModels;
  return {
    id: null,
    group: {
      currentValue,
      options: choices.map((item) => ({
        name: item.name,
        description: item.description,
        value: "modelId" in item ? item.modelId : item.id,
      })),
    },
  };
}
export async function configure(
  session: Session,
  selection: Selection,
  request: (
    method: string,
    params: Record<string, string>,
  ) => Promise<{ configOptions?: Config[] }>,
) {
  const { sessionId } = session;
  const keys = ["model", "effort", "permission"] as const;
  for (const key of keys) {
    const value = selection[key];
    if (!value) continue;
    const control = resolve(session, key);
    ensure(
      control && control.group.options.some((item) => item.value === value),
      "所选配置已不可用，请重新选择模型、推理强度或权限模式。",
    );
    if (control.group.currentValue === value) continue;
    if (control.id) {
      const result = await request("session/set_config_option", {
        sessionId,
        configId: control.id,
        value,
      });
      session.configOptions = result.configOptions;
    } else if (key === "permission" && session.modes) {
      await request("session/set_mode", { sessionId, modeId: value });
      session.modes.currentModeId = value;
    } else if (key === "model" && session.models) {
      await request("session/set_model", { sessionId, modelId: value });
      session.models.currentModelId = value;
    }
  }
  const controls: Controls = {};
  for (const key of keys) {
    const group = resolve(session, key)?.group;
    ensure(
      !selection[key] || group?.currentValue === selection[key],
      "助手未应用所选配置，请重新选择。",
    );
    if (group?.options.length) controls[key] = group;
  }
  return controls;
}
