import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { authorizeSkill, fixture } from "./fixture.ts";

test("reviewed skills run native Node ESM with fetch and workspace fs without Agent tools", async (t) => {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    calls.push(req.url ?? "/");
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body><p>19</p></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const { core } = fixture(t);
  const skill = core.skills.learn("main", {
    title: "网页摘录",
    description: "保存网页内容",
    program: `import { writeFileSync, readFileSync } from "node:fs";
export async function main({url}){
 const res = await fetch(url);
 const html = await res.text();
 const text = html.replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim();
 const path = "summary.txt";
 writeFileSync(path, text, "utf8");
 const content = readFileSync(path, "utf8");
 return {status:"ok",data:{content,hasTools:typeof globalThis.tools !== "undefined"}}
 }`,
    test: `import { main as run } from "./program.mjs"; export function main(){return typeof run === "function"}`,
  });
  await authorizeSkill(core, skill.id);
  const { data } = await core.skills.run("main", skill.id, "program", {
    url: url + "/B",
  });
  assert.equal(data.content, "19");
  assert.equal(data.hasTools, false);
  assert.deepEqual(calls, ["/B"]);
});
