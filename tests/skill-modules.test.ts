import { fixture } from "./fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { registry } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";

const draft = {
  title: "论文筛选",
  description: "按主题筛选",
  program: `
    let count = 0;
    const privateLabel = "AI";
    export const classify = paper => paper.topic === privateLabel;
    function selectPapers(papers) { count++; return papers.filter(classify) }
    export { selectPapers as select };
    export function calls(){ return count }
    export async function main({papers}) {
      return {status:"ok", data:selectPapers(papers).length}
    }`,
  test: `
    import { main as run, classify } from "./program.mjs";
    import { select as pick, calls } from "./program.mjs";
    const privateLabel = "other";
    export async function main(){
      if(typeof selectPapers !== "undefined" || !classify({topic:"AI"})) return false;
      if(pick([]).length !== 0 || calls()!==1) return false;
      const result = await run({papers:[{topic:"AI"},{topic:"other"}]});
      return result.data === 1 && calls()===2;
    }`,
  check: `
    import { select } from "./program.mjs";
    export const main = ({input,result}) => select(input.papers).length===result.data;`,
  examples: [{ input: { papers: [] }, expected: { status: "ok", data: 0 } }],
};

test("program helpers share one instance across imports, with isolated entry calls and a runtime checker", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(20000));
  const summary = await tools.skill_learn.call(draft);
  const skill = core.s.need(summary.id, "skill");
  assert.equal(skill.status, "provisional");
  assert.equal(skill.enabled, true);
  assert.equal(skill.tested?.ok, true);
  const input = { papers: [{ topic: "AI" }] };
  const result = await core.skills.execute("main", skill.id, input);
  assert.deepEqual(result, { status: "ok", data: 1 });

  const failing = await tools.skill_learn.call({
    title: "检查失败",
    description: "检查器返回失败",
    program: "export function main(){return {status:'ok',data:1}}",
    test: "export function main(){return true}",
    check: "export function main(){return false}",
  });
  await assert.rejects(
    core.skills.execute("main", failing.id, {}),
    /Result check failed/,
  );
  assert.equal(tools.skill_test, undefined);
  assert.equal(tools.skill_check, undefined);
});

test("native ESM supports top-level await and Node built-ins", async (t) => {
  const { core } = fixture(t);
  const skill = await core.skills.learn("main", {
    title: "原生模块",
    description: "测试顶层 await 和 node:path",
    program: `import { join } from "node:path";
const ready = await Promise.resolve("ok");
export function main() {
  return { status: ready, data: join("a", "b") };
}`,
    test: `export function main(){return true}`,
  });
  const result = await core.skills.run("main", skill.id, "program", {});
  assert.equal(result.status, "ok");
  assert.match(result.data, /a[\\/]b/);
});

test("syntax errors and missing main fail cleanly during execution", async (t) => {
  const { core } = fixture(t);
  const missingMain = await core.skills.learn("main", {
    title: "缺少入口",
    description: "没有 main",
    program: `export function helper() { return 1 }`,
    test: `export function main(){return true}`,
  });
  await assert.rejects(
    core.skills.run("main", missingMain.id, "program", {}),
    /main function/,
  );

  const badSyntax = await core.skills.learn("main", {
    title: "语法错误",
    description: "语法无效",
    program: `export function main( {`,
    test: `export function main(){return true}`,
  });
  await assert.rejects(
    core.skills.run("main", badSyntax.id, "program", {}),
    /SyntaxError/,
  );
});
