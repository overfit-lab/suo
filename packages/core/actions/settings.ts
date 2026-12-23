import {
  preferenceError,
  workspaceLimits,
} from "../../contracts/settings.ts";
import { Problem } from "../../storage/index.ts";
import type { ActionContext } from "./types.ts";

export function configAction(context: ActionContext) {
  const { core, args } = context;
  const changes = args.values as Record<string, unknown>;
  for (const [key, value] of Object.entries(changes)) {
    const error = preferenceError(key, value, {
      installedBackends: () => core.runtime.installed(),
      availableModels: () => core.runtime.availableModels(),
    });
    if (error) throw new Problem(error);
  }
  const values = { ...core.s.prefs(), ...changes };
  const updated = core.s.patch("preferences", { values });
  if (Object.keys(changes).some((key) => Object.hasOwn(workspaceLimits, key)))
    core.scheduleDrain();
  return updated;
}
