import { applicationEffect } from "../policy/effects.ts";
import { ensure } from "../storage/index.ts";
import type { ToolHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Expose } from "./index.ts";

export function applicationTools(
  work: ToolHost,
  run: RunContext,
  expose: Expose,
) {
  const { s } = work;
  const allowedConnectors = new Set(run.capability.mcp);
  for (const connector of s.all("connector")) {
    if (!connector.enabled || !allowedConnectors.has(connector.id)) continue;
    for (const tool of connector.tools.filter((entry: { name: string }) =>
      connector.allowed.includes(entry.name),
    )) {
      const name = String(tool.name);
      expose(
        name,
        String(tool.description).slice(0, 512),
        {},
        (args) => {
          const current = s.need(connector.id, "connector");
          ensure(
            current.enabled &&
              current.allowed.includes(name) &&
              current.tools.some(
                (entry: { name: string; hash: string }) =>
                  entry.name === name && entry.hash === tool.hash,
              ),
            "Connected tool authorization changed",
            403,
          );
          work.mcp.validate(tool.schema, args);
          return { connector: connector.id, hash: tool.hash };
        },
        {
          external: true,
          connector: connector.id,
          jsonSchema: tool.schema,
          effect: (args) => applicationEffect(tool, args as Record<string, unknown>),
        },
      );
    }
  }
}
