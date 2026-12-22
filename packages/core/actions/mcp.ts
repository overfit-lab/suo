import { ensure } from "../../storage/index.ts";
import { z } from "zod";
import type { ActionHandler } from "./types.ts";

export const mcpActions: Record<string, ActionHandler> = {
  "mcp.add": ({ core, args }) =>
    core.mcp.add(String(args.title ?? ""), args.config),
  "mcp.update": ({ core, args, id, need }) => {
    need("connector");
    return core.mcp.update(id, String(args.title ?? ""), args.config);
  },
  "mcp.delete": ({ core, id, need }) => {
    need("connector");
    return core.mcp.remove(id);
  },
  "mcp.test": ({ core, need }) => core.mcp.discover(need("connector").id),
  "mcp.authorize": ({ core, args, id, need }) => {
    const connector = need("connector");
    const allowed = z.array(z.string()).parse(args.allowed);
    ensure(
      allowed.every((name) =>
        connector.tools.some((tool: { name: string }) => tool.name === name),
      ),
      "工具列表已变化",
    );
    return core.s.patch(id, {
      enabled: allowed.length > 0,
      allowed,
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
