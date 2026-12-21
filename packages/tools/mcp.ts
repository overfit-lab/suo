import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { digest, ensure, Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
const spec = z.discriminatedUnion("transport", [
  z.object({
    transport: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()).max(30).default([]),
  }),
  z.object({
    transport: z.literal("streamable-http"),
    url: z.url().refine((v) => {
      const url = new URL(v);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search
      );
    }, "Requires an HTTPS URL without credentials"),
  }),
]);
export class Connectors {
  store: Store;
  pool = new Map<string, Client>();
  constructor(store: Store) {
    this.store = store;
  }
  add(title: string, config: any) {
    ensure(
      /^[a-zA-Z][a-zA-Z\d_-]{0,24}$/.test(title),
      "Use letters, digits, hyphens or underscores for the connector name",
    );
    ensure(
      !this.store.all("connector").some((c) => c.title === title),
      "Connector name is already in use",
    );
    return this.store.put("connector", {
      title,
      config: spec.parse(config),
      enabled: false,
      tools: [],
      allowed: [],
    });
  }
  async close(id: string) {
    const client = this.pool.get(id);
    this.pool.delete(id);
    await client?.close();
  }
  async connect(connector: Item) {
    let active = this.pool.get(connector.id);
    if (active) return active;
    const cfg = spec.parse(connector.config);
    const client = new Client({ name: "suo", version: "0.2.0" });
    const transport =
      cfg.transport === "stdio"
        ? new StdioClientTransport({
            ...cfg,
            stderr: "ignore",
            env: { PATH: process.env.PATH || "" },
          })
        : new StreamableHTTPClientTransport(new URL(cfg.url), {
            requestInit: { redirect: "error" },
          });
    try {
      await client.connect(transport, { timeout: 15000 });
      this.pool.set(connector.id, client);
      client.onclose = () => {
        if (this.pool.get(connector.id) === client)
          this.pool.delete(connector.id);
      };
      return client;
    } catch (e) {
      await client.close();
      throw e;
    }
  }
  async discover(id: string) {
    const row = this.store.need(id, "connector");
    const client = await this.connect(row);
    let cursor: string | undefined;
    const tools: any[] = [];
    let pages = 0;
    do {
      ensure(++pages <= 30, "Connector returned too many pages");
      const page = await client.listTools({ cursor }, { timeout: 15000 });
      for (const t of page.tools) {
        const name = `ext_${row.title}_${t.name}`.replace(/[^\w-]/g, "_");
        ensure(!tools.some((x) => x.name === name), "Tool name conflict");
        tools.push({
          name,
          remote: t.name,
          annotations: t.annotations,
          schema: t.inputSchema,
          description: t.description || t.name,
          hash: digest(t),
        });
      }
      cursor = page.nextCursor;
      ensure(tools.length <= 256, "Connector has too many tools");
    } while (cursor);
    const allowed = row.allowed.filter((n: string) =>
      tools.some(
        (t) =>
          t.name === n &&
          row.tools.find((p: any) => p.name === n)?.hash === t.hash,
      ),
    );
    return this.store.patch(
      id,
      { tools, allowed, enabled: row.enabled && allowed.length > 0 },
      row.revision,
    );
  }
  validate(schema: any, args: unknown) {
    const Constructor = schema.$schema?.includes("2020-12") ? Ajv2020 : Ajv;
    const validator = new Constructor({
      strict: false,
      validateFormats: false,
      ownProperties: true,
    });
    ensure(!schema.$async, "Async tool validation is not supported");
    const validate = validator.compile(schema);
    ensure(
      validate(args),
      "Tool arguments do not match the schema: " + validator.errorsText(validate.errors),
    );
  }
  async call(id: string, name: string, args: any, hash: string) {
    const current = this.store.need(id, "connector");
    ensure(
      current.enabled && current.allowed.includes(name),
      "Connector authorization was revoked",
      403,
    );
    const row = await this.discover(id);
    const tool = row.tools.find((t: any) => t.name === name);
    ensure(
      row.enabled && row.allowed.includes(name) && tool?.hash === hash,
      "Tool authorization or definition changed; authorize again",
      403,
    );
    this.validate(tool.schema, args);
    const client = await this.connect(row);
    const result = await client.callTool(
      { name: tool.remote, arguments: args },
      { timeout: 20000 },
    );
    ensure(!result.isError, "Connected tool returned an error");
    const json = JSON.stringify(result.structuredContent ?? result.content);
    return json.length <= 16384
      ? json
      : JSON.stringify({ truncated: true, preview: json.slice(0, 12000) });
  }
}
