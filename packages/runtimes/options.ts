import { ensure } from "../storage/index.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import {
  defaultPermissionMapping,
  type AdapterPermissionMapping,
} from "./adapters.ts";

export type Selection = {
  model?: string | null;
  effort?: string | null;
  permission?: string | null;
};
export type Choice = { value: string; name: string; description?: string | null };
export type Group = { currentValue: string; options: Choice[] };
export type Controls = Partial<Record<keyof Selection, Group>>;
export interface AcpCatalog {
  model?: Group;
  efforts: Record<string, Group>;
  updatedAt: number;
}
type Config = {
  id: string;
  category?: string | null;
  type: string;
  currentValue: string;
  options: (Choice | { options: Choice[] })[];
};
type SessionMode = {
  id: string;
  name: string;
  description?: string;
};
type SessionModel = {
  modelId: string;
  name: string;
  description?: string;
};
export type Session = {
  sessionId: string;
  configOptions?: Config[];
  modes?: { currentModeId: string; availableModes: SessionMode[] };
  models?: { currentModelId: string; availableModels: SessionModel[] };
};
const categories = {
  model: ["model"],
  effort: ["thought_level", "reasoning_effort", "effort", "reasoning"],
};
function nativeMode(
  session: Session,
  permission: string | null | undefined,
  mapping: AdapterPermissionMapping,
) {
  const group = resolve(session, "permission", mapping)?.group;
  if (!group) {
    ensure(
      !isReadOnly(permission),
      "The current assistant cannot confirm read-only permission; choose one that supports read-only mode.",
      403,
    );
    return undefined;
  }
  const choices = isReadOnly(permission)
    ? mapping.readOnlyModes
    : mapping.defaultModes;
  const mode = choices.find((value) =>
    group.options.some((option) => option.value === value),
  );
  ensure(mode, "The current assistant lacks a matching permission mode; switch assistants or adjust permissions.", 403);
  return mode;
}
function resolve(
  session: Session,
  key: keyof Selection,
  mapping: AdapterPermissionMapping,
) {
  const names =
    key === "permission" ? mapping.categories : categories[key];
  const config = session.configOptions?.find(
    (option) =>
      option.type === "select" &&
      names.includes((option.category || option.id).replaceAll("-", "_")),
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
  if (key === "model" && session.models) {
    const { currentModelId, availableModels } = session.models;
    return {
      id: null,
      group: {
        currentValue: currentModelId,
        options: availableModels.map(({ modelId, name, description }) => ({
          value: modelId,
          name,
          description,
        })),
      },
    };
  }
  if (key !== "permission" || !session.modes) return;
  const { currentModeId, availableModes } = session.modes;
  return {
    id: null,
    group: {
      currentValue: currentModeId,
      options: availableModes.map(({ id, name, description }) => ({
        value: id,
        name,
        description,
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
  applyPermission: boolean,
  mapping: AdapterPermissionMapping = defaultPermissionMapping,
) {
  const { sessionId } = session;
  const keys = ["model", "effort", "permission"] as const;
  for (const key of keys) {
    if (key === "permission" && applyPermission)
      selection.permission = nativeMode(session, selection.permission, mapping);
    const value = selection[key];
    if (!value) continue;
    const control = resolve(session, key, mapping);
    ensure(
      control && control.group.options.some((item) => item.value === value),
      "The selected configuration is unavailable; choose the model, reasoning effort or permission mode again.",
    );
    if (control.group.currentValue === value) continue;
    if (control.id) {
      const result = await request("session/set_config_option", {
        sessionId,
        configId: control.id,
        value,
      });
      session.configOptions = result.configOptions;
    } else if (key === "model" && session.models) {
      await request("session/set_model", { sessionId, modelId: value });
      session.models.currentModelId = value;
    } else if (key === "permission" && session.modes) {
      await request("session/set_mode", { sessionId, modeId: value });
      session.modes.currentModeId = value;
    }
  }
  const controls: Controls = {};
  for (const key of keys) {
    const group = resolve(session, key, mapping)?.group;
    ensure(
      !selection[key] || group?.currentValue === selection[key],
      "The assistant did not apply the selected configuration; choose again.",
    );
    if (group?.options.length) controls[key] = group;
  }
  return controls;
}

export function controlsFromCatalog(
  catalog: AcpCatalog,
  model?: string,
): Controls {
  const result: Controls = {};
  const activeModel = model || catalog.model?.currentValue || "";
  if (catalog.model?.options.length) {
    result.model = {
      ...catalog.model,
      currentValue: activeModel || catalog.model.currentValue,
    };
  }
  const effort =
    (activeModel ? catalog.efforts[activeModel] : undefined) ??
    (catalog.model?.currentValue
      ? catalog.efforts[catalog.model.currentValue]
      : undefined) ??
    catalog.efforts[""];
  if (effort?.options.length) result.effort = effort;
  return result;
}

export async function probeCatalog(
  session: Session,
  request: (
    method: string,
    params: Record<string, string>,
  ) => Promise<{ configOptions?: Config[] }>,
  mapping: AdapterPermissionMapping = defaultPermissionMapping,
  options?: { maxModels?: number; timeoutMs?: number },
): Promise<AcpCatalog> {
  const modelControl = resolve(session, "model", mapping);
  const efforts: Record<string, Group> = {};
  const recordEffort = (modelId: string, current: Session) => {
    const effort = resolve(current, "effort", mapping)?.group;
    if (effort?.options.length) efforts[modelId] = effort;
  };
  const initialModel = modelControl?.group.currentValue ?? "";
  recordEffort(initialModel, session);

  if (modelControl?.id && modelControl.group.options.length > 1) {
    const maxModels = options?.maxModels ?? 32;
    const deadline = Date.now() + (options?.timeoutMs ?? 5_000);
    const seen = new Set<string>(initialModel ? [initialModel] : []);
    let probed = 0;
    for (const choice of modelControl.group.options) {
      if (!choice.value || seen.has(choice.value)) continue;
      seen.add(choice.value);
      if (probed >= maxModels) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      probed++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          request("session/set_config_option", {
            sessionId: session.sessionId,
            configId: modelControl.id,
            value: choice.value,
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("probe_timeout")),
              remaining,
            );
          }),
        ]);
        if (Array.isArray(result?.configOptions)) {
          recordEffort(choice.value, {
            ...session,
            configOptions: result.configOptions,
          });
        }
      } catch (error) {
        if (error instanceof Error && error.message === "probe_timeout") break;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }

  return {
    model: modelControl?.group.options.length ? modelControl.group : undefined,
    efforts,
    updatedAt: Date.now(),
  };
}
