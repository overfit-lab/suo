import test from "node:test";
import assert from "node:assert/strict";
import { authorizeSkill, fixture } from "./fixture.ts";
import { webFixture } from "./web-fixture.ts";

test("reviewed skills discover shared tools, edit files and deliver web content without a model", async (t) => {
  const { core } = fixture(t);
  const { url, calls } = await webFixture(t);
  const skill = core.skills.learn("main", {
    title: "网页摘录",
    description: "保存网页标题",
    program: `export async function main({url}){
 const catalog=await tools.tool_search({query:"web_fetch,read"});
 const page=await tools.web_fetch({url});
 const path="summary.txt";
 await tools.write({path,content:page.title});
 const {hash}=await tools.read({path});
 await tools.edit({path,hash,oldText:page.title,newText:page.text});
 const {text:content}=await tools.read({path});
 const file=await tools.artifact_create({title:path,content});
 const copy=await tools.artifact_get({id:file.id});
 return {status:"ok",data:{content:copy.content,names:Object.keys(tools),found:catalog.items.map(item=>item.name)}}
 }`,
    test: "export function main(){return true}",
  });
  await authorizeSkill(core, skill.id);
  const { data } = await core.skills.run("main", skill.id, "program", {
    url: url + "/B",
  });
  assert.equal(data.content, "19");
  assert.deepEqual(calls, ["/B"]);
  assert.deepEqual(data.found.slice(0, 2), ["read", "web_fetch"]);
  for (const name of [
    "ls",
    "find",
    "grep",
    "browser",
    "web_search",
    "memory_search",
    "skill_run",
    "bash",
    "process",
  ])
    assert.ok(data.names.includes(name), name);
  assert.equal(core.s.all("approval").length, 0);
});

test("nested skill checks require their own review and reject circular calls", async (t) => {
  const { core } = fixture(t);
  const draft = {
    title: "核对",
    description: "调用另一个检查器",
    program: `export async function main(input){return tools.skill_check({id:input.id,input:{},result:{}})}`,
    test: "export function main(){return true}",
    check: "export function main(){return true}",
  };
  const outer = core.skills.learn("main", draft);
  const inner = core.skills.learn("main", draft);
  await authorizeSkill(core, outer.id);
  const check = (id: string) =>
    core.skills.run("main", outer.id, "program", { id });
  await assert.rejects(check(inner.id), /[Aa]uthoriz/);
  await authorizeSkill(core, inner.id);
  assert.equal(await check(inner.id), true);
  await assert.rejects(check(outer.id), /cycle/);
});
