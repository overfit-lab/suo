import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Suo } from "../packages/core/index.ts";
import { registry } from "../packages/tools/index.ts";
import { webFetch, webPolicy } from "../packages/tools/web.ts";
import { webFixture } from "./web-fixture.ts";

test("Web access rejects private addresses, credentials, unsupported schemes and redirects to local resources", async (t) => {
  const { url, calls } = await webFixture(t);
  for (const input of [
    "http://127.1/",
    "http://10.1.2.3/",
    "http://[::1]",
    "https://[::ffff:7f00:1]/",
    "http://169.254.169.254/",
    "file:///etc/hosts",
    "http://a:b@example.org/",
    "http://example.org:4433",
    "http://0x7f000001/",
  ]) {
    await assert.rejects(webFetch(input, 0, t.signal), /Local, private|Only public/);
  }
  await assert.rejects(webFetch(url + "/redirect", 0, t.signal), /Local, private/);
  assert.deepEqual(calls, ["/redirect"]);
  const result = await webFetch(url + "/next", 0, t.signal);
  assert.equal(result.title, "B");
  assert.equal(result.text, "19");
  assert.equal(result.url, url + "/B");
  const page = await webFetch(url + "/", 0, t.signal);
  assert.ok(page.text.includes("列表"));
  assert.doesNotMatch(page.text, /secret|script/);
  assert.equal(page.links[0].url, url + "/B");
});
test("Code Mode searches once, reads three HTML pages in parallel and compares prices with the actual tool registry", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "suo-web-run-"));
  const core = new Suo(root);
  t.after(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { url, calls } = await webFixture(t);
  t.mock.method(core.search, "key", () => undefined);
  const search = t.mock.method(
    globalThis,
    "fetch",
    async (input: unknown, init: RequestInit) => {
      assert.equal(input, "https://mcp.exa.ai/mcp");
      assert.equal(
        JSON.parse(String(init.body)).params.arguments.query,
        "prices",
      );
      const text = ["A", "B", "C", "C"]
        .map(
          (name) => `Title: ${name}\nURL: ${url}/${name}\nHighlights: example`,
        )
        .join("\n---\n");
      return new Response(
        "event: message\ndata: " +
          JSON.stringify({ result: { content: [{ text }] } }) +
          "\n\n",
      );
    },
  );
  const tools = registry(core, "main", "review", t.signal);
  const result = await tools.code_mode.call({
    code: `const hits = await tools.web_search({query:'prices', count:5});
    const pages=await Promise.all(hits.map(({url})=>tools.web_fetch({url})));
    state.prices=pages.map(row=>Number(row.text));
    return hits[state.prices.indexOf(Math.min(...state.prices))].title`,
  });
  assert.equal(result, "B");
  assert.equal(
    await tools.code_mode.call({
      code: "return state.prices.reduce((a,b)=>a+b,0)",
    }),
    84,
  );
  assert.deepEqual(calls.sort(), ["/A", "/B", "/C"]);
  assert.equal(search.mock.callCount(), 1);
  assert.equal(
    core.s
      .all("operation")
      .filter((x) => x.title === "web_fetch" && x.status === "completed")
      .length,
    3,
  );
});
test("Configured search providers use their own credentials and fail without silently switching services", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "suo-web-keys-"));
  const core = new Suo(root);
  t.after(async () => {
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const service of ["exa", "brave", "tavily"])
    core.runtime.credentials.set("search." + service, "secret-" + service);
  assert.equal(core.search.provider("auto"), "tavily");
  assert.doesNotMatch(JSON.stringify(core.snapshot()), /secret-/);
  const requests = t.mock.method(
    globalThis,
    "fetch",
    async (input: unknown, init: RequestInit) => {
      const hostname = new URL(String(input)).hostname;
      const headers = new Headers(init.headers);
      const item = {
        title: "Result",
        url: "https://example.com/",
        text: "preview",
        description: "preview",
        content: "preview",
      };
      if (hostname === "api.search.brave.com") {
        assert.equal(headers.get("x-subscription-token"), "secret-brave");
        return Response.json({ web: { results: [item] } });
      }
      if (hostname === "api.tavily.com")
        assert.equal(headers.get("authorization"), "Bearer secret-tavily");
      else {
        assert.equal(hostname, "api.exa.ai");
        assert.equal(headers.get("x-api-key"), "secret-exa");
      }
      return Response.json({ results: [item] });
    },
  );
  for (const service of ["exa", "brave", "tavily"]) {
    const [hit] = await core.search.query(service, "test", 1, t.signal);
    assert.equal(hit.provider, service);
    assert.equal(hit.text, "preview");
  }
  requests.mock.mockImplementation(
    async () => new Response("", { status: 429 }),
  );
  await assert.rejects(core.search.query("auto", "test", 1, t.signal), /429/);
  await assert.rejects(core.search.query("off", "test", 1, t.signal), /disabled/);
  assert.equal(requests.mock.callCount(), 4);
  assert.equal(webPolicy({ "search.provider": "off" }, "codex").search, "off");
  assert.equal(
    webPolicy({ "search.provider": "auto" }, "codex").search,
    "native",
  );
  assert.equal(
    webPolicy({ "search.provider": "auto" }, "codex", false).search,
    "off",
  );
});
