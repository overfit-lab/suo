import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}
let connection, disabledTools;
const config = { engine: "light", depth: "low", access: "default" };
const legacy = process.argv.includes("--legacy");
function configOptions() {
  const group = (id, category, values) => ({
    id,
    name: id,
    category,
    type: "select",
    currentValue: config[id],
    options: [
      {
        group: "main",
        name: "main",
        options: values.map((value) => ({ value, name: value })),
      },
    ],
  });
  return [
    group("engine", "model", ["light", "pro"]),
    group(
      "depth",
      "thought_level",
      config.engine === "light" ? ["low"] : ["low", "high"],
    ),
    group("access", "mode", ["default", "read-only"]),
  ];
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize")
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        agentCapabilities: {},
      },
    });
  if (method === "session/new") {
    disabledTools = params._meta?.claudeCode?.options?.disallowedTools;
    const [server] = params.mcpServers;
    if (server) {
      connection = new Client({ name: "fixture", version: "1" });
      await connection.connect(
        new StdioClientTransport({
          ...server,
          env: Object.fromEntries(
            server.env.map((pair) => [pair.name, pair.value]),
          ),
        }),
      );
    }
    send({
      id,
      result: legacy
        ? {
            sessionId: "demo",
            models: {
              currentModelId: "light",
              availableModels: ["light", "pro"].map((modelId) => ({
                name: modelId,
                modelId,
              })),
            },
            modes: {
              currentModeId: "default",
              availableModes: ["default", "read-only"].map((id) => ({
                id,
                name: id,
              })),
            },
          }
        : { sessionId: "demo", configOptions: configOptions() },
    });
  }
  if (legacy && method === "session/set_model") {
    config.engine = params.modelId;
    send({ id, result: {} });
  }
  if (legacy && method === "session/set_mode") {
    config.access = params.modeId;
    send({ id, result: {} });
  }
  if (method === "session/set_config_option") {
    const { configId, value } = params;
    if (
      !configOptions()
        .find((item) => item.id === configId)
        ?.options[0].options.some((choice) => choice.value === value)
    )
      throw new Error("Unavailable choice");
    config[configId] = value;
    send({ id, result: { configOptions: configOptions() } });
  }
  if (method === "session/prompt") {
    const { tools } = await connection.listTools();
    const { content } = await connection.callTool({
      name: "suo_status_get",
      arguments: {},
    });
    const active = JSON.parse(content[0].text);
    const canEdit = tools.some((tool) => tool.name === "suo_tree_evolve");
    if (canEdit) {
      let prior;
      for (const template of ["初稿", "终稿"]) {
        const saved = await connection.callTool({
          name: "suo_tree_evolve",
          arguments: {
            title: "ACP 规则",
            definition: { on: "demo.acp", root: { type: "remind", template } },
            ...(prior ? { id: prior.id, revision: prior.revision } : {}),
          },
        });
        if (saved.isError) throw new Error(saved.content[0].text);
        prior = JSON.parse(saved.content[0].text);
      }
    }
    const text = process.argv.includes("--tools")
      ? JSON.stringify({
          names: tools.map((t) => t.name),
          config: JSON.parse(process.env.CODEX_CONFIG || "{}"),
          disabledTools,
        })
      : config.engine === "pro"
        ? `${config.engine} ${config.depth} ${config.access} ${canEdit ? "writable" : "restricted"}`
        : `${active.chat} ${tools.some((tool) => tool.name === "suo_skill_learn") ? "author" : "worker"}`;
    send({
      method: "session/update",
      params: {
        sessionId: "demo",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        },
      },
    });
    await connection.close();
    send({ id, result: { stopReason: "end_turn" } });
  }
}
