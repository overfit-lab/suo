import type { EmailService } from "../email/service.ts";
import type { FeedService } from "../feeds/service.ts";
import type { Connectors } from "../mcp/index.ts";
import type { SchedulerHost } from "../scheduler/types.ts";
import type { Search } from "../shared/net.ts";

export interface ToolHost extends SchedulerHost {
  mcp: Connectors;
  search: Search;
  feeds: FeedService;
  email: EmailService;
}
