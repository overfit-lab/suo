import {
  preferenceError,
  workspaceLimits,
} from "../../contracts/settings.ts";
import { ensure, Problem } from "../../storage/index.ts";
import type { ActionContext } from "./types.ts";

export function configAction(context: ActionContext) {
  const { core, args } = context;
  ensure(
    args.values && typeof args.values === "object" && !Array.isArray(args.values),
    "设置项格式无效",
  );
  const changes = args.values as Record<string, unknown>;
  for (const [key, value] of Object.entries(changes)) {
    const error = preferenceError(key, value, {
      installedBackends: () => core.runtime.installed(),
      availableModels: () => core.runtime.availableModels(),
    });
    if (error) throw new Problem(error);
  }
  const updated = core.s.tx(() => {
    const values = { ...core.s.prefs(), ...changes };
    return core.s.patch("preferences", { values });
  });
  if (Object.keys(changes).some((key) => Object.hasOwn(workspaceLimits, key)))
    core.scheduleDrain();
  return updated;
}
