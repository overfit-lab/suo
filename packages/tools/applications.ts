import { applicationEffect } from "../permissions/effects.ts";
import { ensure } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import type { Expose } from "./index.ts";
export function applicationTools(
  work: Life,
  project: Item | undefined,
  expose: Expose,
) {
  const { s } = work;
  for (const conn of s
    .all("connector")
    .filter(
      (c) =>
        c.enabled &&
        (!project?.connector || (!!project.binding && project.connector === c.id)),
    ))
    for (const tool of conn.tools.filter((t: any) =>
      conn.allowed.includes(t.name),
    )) {
      expose(
        tool.name,
        String(tool.description).slice(0, 512),
        {},
        (a) => {
          if (project?.connector)
            ensure(
              s.get(project.id)?.binding === project.binding,
              "Project authorization changed",
              403,
            );
          const current = s.need(conn.id, "connector");
          ensure(
            current.enabled &&
              current.allowed.includes(tool.name) &&
              current.tools.some(
                (entry: any) =>
                  entry.name === tool.name && entry.hash === tool.hash,
              ),
            "Connected tool authorization changed",
            403,
          );
          work.mcp.validate(tool.schema, a);
          return { connector: conn.id, hash: tool.hash };
        },
        {
          external: true,
          connector: conn.id,
          jsonSchema: tool.schema,
          effect: (a) => applicationEffect(tool, a),
        },
      );
    }
}
