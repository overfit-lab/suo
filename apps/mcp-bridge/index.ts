import { toolNames } from "../../packages/contracts/toolNames.ts";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const RPC_TIMEOUT_MS = 120_000;

const toolSchema = z.object({
  name: z.string(),
  description: z.string().optional().default(""),
  schema: z.record(z.string(), z.unknown()),
});
const resourceSchema = z.object({
  id: z.string(),
  title: z.string().default(""),
  uri: z.string(),
});
const listResponse = z.object({
  tools: z.array(toolSchema),
  resources: z.array(resourceSchema),
});
type BridgeTool = z.infer<typeof toolSchema>;
type BridgeResource = z.infer<typeof resourceSchema>;

const bridgeUrl = process.env.SUO_BRIDGE_URL;
const bridgeToken = process.env.SUO_BRIDGE_TOKEN;
if (!bridgeUrl || !bridgeToken)
  throw new Error("MCP bridge requires SUO_BRIDGE_URL and SUO_BRIDGE_TOKEN");

let lastToolsDigest: string | null = null;

async function rpc(
  body: Record<string, unknown>,
): Promise<{ data: unknown; toolsDigest: string | null }> {
  const response = await fetch(`${bridgeUrl}/bridge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      authorization: `Bearer ${bridgeToken}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    const diagnostic = data.diagnostic
      ? JSON.stringify(data.diagnostic)
      : undefined;
    throw new Error(
      diagnostic ||
        (typeof data.message === "string"
          ? data.message
          : "Authorization expired"),
    );
  }
  return {
    data,
    toolsDigest: response.headers.get("x-suo-tools-digest"),
  };
}

const server = new McpServer({ name: "suo", version: "0.2.1" });
const names = toolNames(false);
const registered = new Map<
  string,
  { signature: string; remove: () => void }
>();

async function list(): Promise<{
  tools: BridgeTool[];
  resources: BridgeResource[];
}> {
  const { data, toolsDigest } = await rpc({ op: "list" });
  if (toolsDigest !== null) lastToolsDigest = toolsDigest;
  return listResponse.parse(data);
}

function syncTools(entries: BridgeTool[]) {
  const active = new Set(entries.map((entry) => entry.name));
  for (const [name, registeredTool] of registered) {
    if (active.has(name)) continue;
    registeredTool.remove();
    registered.delete(name);
  }
  for (const tool of entries) {
    const signature = JSON.stringify([tool.description, tool.schema]);
    const existing = registered.get(tool.name);
    if (existing?.signature === signature) continue;
    existing?.remove();
    const inputSchema = z.fromJSONSchema(tool.schema);
    const entry = server.registerTool(
      names.exposed(tool.name),
      { description: tool.description, inputSchema },
      async (args: unknown) => {
        const { data, toolsDigest } = await rpc({
          op: "call",
          name: tool.name,
          args,
        });
        // Only re-fetch tool schemas when the server signals the listed tool set changed.
        if (toolsDigest !== null && toolsDigest !== lastToolsDigest) {
          try {
            syncTools((await list()).tools);
          } catch {
            // Next call or reconnect refreshes stale schemas.
          }
        }
        return { content: [{ type: "text", text: JSON.stringify(data) }] };
      },
    );
    registered.set(tool.name, { signature, remove: () => entry.remove() });
  }
}

const initial = await list();
syncTools(initial.tools);
for (const item of initial.resources)
  server.registerResource(
    item.id,
    item.uri,
    { description: item.title, mimeType: "application/json" },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          text: JSON.stringify((await rpc({ op: "read", id: item.id })).data),
        },
      ],
    }),
  );
await server.connect(new StdioServerTransport());
