import type { EmailService } from "../email/service.ts";
import type { FeedService } from "../feeds/service.ts";
import type { LearningHost } from "../learning/types.ts";
import type { Projects } from "../projects/index.ts";
import type { Store } from "../storage/index.ts";
import type { Workspaces } from "../workspaces/index.ts";
import type { ProjectWatcher } from "./watch.ts";

export interface SchedulerHost extends LearningHost {
  s: Store;
  busy: boolean;
  closed: boolean;
  watcher: ProjectWatcher;
  projects: Projects;
  workspaces: Workspaces;
  email: EmailService;
  feeds: FeedService;
}
