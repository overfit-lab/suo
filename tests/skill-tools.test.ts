import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { registry } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";

test("self-tested program skills run native Node ESM with fetch and workspace fs without Agent tools", async (t) => {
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
  const skill = await core.skills.learn("main", {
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
  assert.equal(skill.status, "provisional");
  assert.equal(skill.enabled, true);
  const { data } = await core.skills.run("main", skill.id, "program", {
    url: url + "/B",
  });
  assert.equal(data.content, "19");
  assert.equal(data.hasTools, false);
  assert.deepEqual(calls, ["/B"]);
});

test("program skill submission requires both program and test and failed self-tests preserve the active skill", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(20000));
  await assert.rejects(
    tools.skill_learn.call({
      title: "缺少测试",
      description: "程序技能必须同时提交测试",
      program: "export function main(){return {status:'ok'}}",
    }),
    /both its program and its test/,
  );
  const active = await core.skills.learn("main", {
    title: "计算",
    description: "计算平方",
    program: "export function main({n}){return {status:'ok',data:n*n}}",
    test: "export function main(){return true}",
  });
  const before = core.s.need(active.id);
  await assert.rejects(
    tools.skill_learn.call({
      id: active.id,
      title: "计算",
      description: "改坏",
      program: "export function main({n}){return {status:'ok',data:0}}",
      test: "export function main(){return false}",
    }),
    /自测未通过/,
  );
  const after = core.s.need(active.id);
  assert.equal(after.versions.length, 1);
  assert.equal(after.activeVersion, 1);
  assert.equal(after.enabled, true);
  assert.equal(after.hash, before.hash);
  const listed = await tools.skill_list.call({});
  const row = listed.find((item: { id: string }) => item.id === active.id);
  assert.ok(row);
  assert.equal("versions" in row, false);
  assert.equal("program" in row, false);
  assert.equal(
    (await tools.skill_get.call({ id: active.id })).program,
    before.program,
  );
});

test("review_first holds a new program skill until owner approval, then reruns self-test", async (t) => {
  const { core } = fixture(t);
  await action(core, "main", "config", {
    values: { "learning.mode": "review_first" },
  });
  const skill = await core.skills.learn("main", {
    title: "待审核技能",
    description: "等待批准",
    program: "export function main(){return {status:'ok',data:'approved'}}",
    test: "export function main(){return true}",
  });
  assert.equal(skill.status, "proposed");
  assert.equal(skill.enabled, false);
  assert.equal(skill.activeVersion, null);
  assert.equal(skill.pendingVersion, 1);
  await assert.rejects(
    core.skills.execute("main", skill.id, {}),
    /no active version/,
  );
  const approved = await action(core, "main", "skill.approve", {
    id: skill.id,
  });
  assert.equal(approved.status, "provisional");
  assert.equal(approved.enabled, true);
  assert.equal(approved.activeVersion, 1);
  assert.deepEqual(await core.skills.execute("main", skill.id, {}), {
    status: "ok",
    data: "approved",
  });
});
