import { toolNames } from "../../packages/contracts/toolNames.ts";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
const rpc = async (body: object) => {
  const response = await fetch(`${process.env.SUO_BRIDGE_URL}/bridge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authorization: `Bearer ${process.env.SUO_BRIDGE_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as any;
  if (!response.ok)
    throw new Error(data.diagnostic ? JSON.stringify(data.diagnostic) : data.message || "Authorization expired");
  return data;
};
const server = new McpServer({ name: "suo", version: "0.2.1" });
const { tools, resources } = await rpc({ op: "list" });
const names = toolNames(false);
const registered = new Map<string, () => void>();
function syncTools(entries: typeof tools) {
  const active = new Set(entries.map((entry: { name: string }) => entry.name));
  for (const [name, remove] of registered) {
    if (active.has(name)) continue;
    remove();
    registered.delete(name);
  }
  for (const tool of entries) {
    if (registered.has(tool.name)) continue;
    const inputSchema = z.fromJSONSchema(tool.schema) as z.ZodObject;
    const entry = server.registerTool(
      names.exposed(tool.name),
      { description: tool.description, inputSchema },
      async (args) => {
        const data = await rpc({ op: "call", name: tool.name, args });
        syncTools((await rpc({ op: "list" })).tools);
        return { content: [{ type: "text", text: JSON.stringify(data) }] };
      },
    );
    registered.set(tool.name, () => entry.remove());
  }
}
syncTools(tools);
for (const item of resources)
  server.registerResource(
    item.id,
    item.uri,
    { description: item.title, mimeType: "application/json" },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          text: JSON.stringify(await rpc({ op: "read", id: item.id })),
        },
      ],
    }),
  );
await server.connect(new StdioServerTransport());
