import { createInterface } from "node:readline";
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}
let connection, disabledTools, systemPrompt, sessionCwd;
const config = { engine: "light", depth: "low", access: "default" };
const sessionModes = process.argv.includes("--session-modes");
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
    ...(sessionModes
      ? []
      : [group("access", "mode", ["default", "read-only"])]),
  ];
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize")
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        agentCapabilities: process.argv.includes("--system")
          ? { sessionCapabilities: { systemPrompt: {} } }
          : {},
      },
    });
  if (method === "session/new") {
    systemPrompt = params.systemPrompt;
    disabledTools = params._meta?.claudeCode?.options?.disallowedTools;
    sessionCwd = params.cwd;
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
      result: {
        sessionId: "demo",
        configOptions: configOptions(),
        modes: sessionModes
          ? {
              currentModeId: "default",
              availableModes: ["default", "read-only"].map((id) => ({
                id,
                name: id,
              })),
            }
          : undefined,
      },
    });
  }
  if (sessionModes && method === "session/set_mode") {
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
    if (process.argv.includes("--review")) {
      if (connection || config.access !== "read-only")
        throw new Error("Expected isolated read-only review");
      const gate = process.argv.indexOf("--review-gate");
      if (gate >= 0) {
        const path = process.argv[gate + 1];
        writeFileSync(path, "ready");
        while (existsSync(path)) await wait(10);
      }
      const text = JSON.stringify({
        memories: [{ content: "测试结果按状态分组" }],
        skills: [
          { title: "整理测试结果", description: "区分通过、失败和跳过的用例" },
        ],
      });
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
      send({ id, result: { stopReason: "end_turn" } });
      continue;
    }
    if (process.argv.includes("--progress")) {
      const update = (update) =>
        send({
          method: "session/update",
          params: { sessionId: "demo", update },
        });
      const plan = (status) =>
        update({
          sessionUpdate: "plan",
          entries: [{ content: "核对项目文档", priority: "high", status }],
        });
      plan("in_progress");
      update({
        sessionUpdate: "tool_call",
        toolCallId: "read-doc",
        title: "Read private command",
        kind: "read",
        status: "in_progress",
        locations: [{ path: "/private/folder/report.md" }],
        rawInput: { secret: "private-input" },
      });
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "read-doc",
        status: "completed",
        rawOutput: "private-output",
      });
      update({
        sessionUpdate: "tool_call",
        toolCallId: "bridge",
        title: "suo_status_get",
        kind: "other",
        status: "completed",
      });
      update({
        sessionUpdate: "tool_call",
        toolCallId: "thought",
        title: "private-thought",
        kind: "think",
        status: "completed",
      });
      plan("completed");
    }
    await connection.callTool({
      name: "suo_tool_search",
      arguments: { query: "tree_evolve,skill_learn" },
    });
    const { tools } = await connection.listTools();
    const { content } = await connection.callTool({
      name: "suo_status_get",
      arguments: {},
    });
    const active = JSON.parse(content[0].text);
    const canEdit = tools.some((tool) => tool.name === "suo_tree_evolve");
    const inspectOnly =
      process.argv.includes("--tools") || process.argv.includes("--prompt");
    if (canEdit && !inspectOnly) {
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
    const text = process.argv.includes("--prompt")
      ? JSON.stringify({ systemPrompt, prompt: params.prompt })
      : process.argv.includes("--tools")
        ? JSON.stringify({
            names: tools.map((t) => t.name),
            config: JSON.parse(process.env.CODEX_CONFIG || "{}"),
            disabledTools,
            cwd: sessionCwd,
          })
        : config.engine === "pro"
          ? `${config.engine} ${config.depth} ${config.access} ${canEdit ? "writable" : "restricted"}`
          : `${active.conversationId} ${tools.some((tool) => tool.name === "suo_skill_learn") ? "author" : "worker"}`;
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
    send({ id, result: { stopReason: "end_turn" } });
  }
}
