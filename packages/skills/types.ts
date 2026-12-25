import type { Store } from "../storage/index.ts";
import type { Workspaces } from "../workspaces/index.ts";

export interface SkillHost {
  s: Store;
  workspaces: Workspaces;
}
