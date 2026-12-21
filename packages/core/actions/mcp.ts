import { ensure } from "../../storage/index.ts";
import type { ActionHandler } from "./types.ts";

export const mcpActions: Record<string, ActionHandler> = {
  "mcp.add": ({ core, args }) => core.mcp.add(args.title, args.config),
  "mcp.update": ({ core, args, id, need }) => {
    need("connector");
    return core.mcp.update(id, args.title, args.config);
  },
  "mcp.delete": ({ core, id, need }) => {
    need("connector");
    return core.mcp.remove(id);
  },
  "mcp.test": ({ core, need }) => core.mcp.discover(need("connector").id),
  "mcp.authorize": ({ core, args, id, need }) => {
    const connector = need("connector");
    ensure(
      args.allowed.every((name: string) =>
        connector.tools.some((tool: any) => tool.name === name),
      ),
      "工具列表已变化",
    );
    return core.s.patch(id, {
      enabled: args.allowed.length > 0,
      allowed: args.allowed,
    });
  },
  "mcp.disable": async ({ core, id, need }) => {
    need("connector");
    const row = core.s.patch(id, { enabled: false, allowed: [] });
    await core.mcp.close(id);
    return row;
  },
  "mcp.oauth_logout": ({ core, id, need }) => {
    need("connector");
    return core.mcp.logoutOAuth(id);
  },
};
