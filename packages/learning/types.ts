import type { BehaviorHost } from "../behavior/types.ts";
import type { Tree } from "../behavior/index.ts";
import type { Memory } from "../memory/index.ts";
import type { Runtimes } from "../runtimes/index.ts";
import type { Skills } from "../skills/index.ts";
import type { Store } from "../storage/index.ts";
import type { Maintenance } from "./maintenance.ts";

export interface LearningHost extends BehaviorHost {
  s: Store;
  closed: boolean;
  maintenance: Maintenance;
  memory: Memory;
  runtime: Runtimes;
  skills: Skills;
  tree: Tree;
}
