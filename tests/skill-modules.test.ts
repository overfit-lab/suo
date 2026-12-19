import { authorizeSkill } from "./fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { setup } from "./server.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { SkillModuleError } from "../packages/skills/modules.ts";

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

test("program helpers share one instance across imports, with isolated entry calls and a real checker", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(20000));
  const { id } = await tools.skill_learn.call(draft);
  await authorizeSkill(core, id);
  const tested = await tools.skill_test.call({ id });
  assert.equal(tested.tested.ok, true, tested.tested.reason);
  const input = { papers: [{ topic: "AI" }] };
  const result = await core.skills.execute("main", id, input, undefined, {
    trial: true,
  });
  assert.deepEqual(result, { status: "ok", data: 1 });
  assert.equal(
    await tools.skill_check.call({
      id,
      input,
      result: { status: "ok", data: 0 },
    }),
    false,
  );
});

test("module failures precede version creation and leave prior versions intact", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(20000));
  const prior = core.skills.learn("main", draft);
  const invalid = [
    ["program", "export function helper(){}", "MISSING_MAIN"],
    ["program", "export const main=42", "EXPORT_TYPE"],
    ["program", "export default function main(){}", "EXPORT_FORM"],
    ["program", "export * from './tool.mjs'", "EXPORT_FORM"],
    ["program", "export { main } from './tool.mjs'", "RE_EXPORT"],
    [
      "program",
      "export function main(){return import('node:fs')}",
      "MODULE_ACCESS",
    ],
    ["program", "export function main(){return import.meta}", "MODULE_ACCESS"],
    ["program", "await foo();export function main(){}", "TOP_LEVEL_AWAIT"],
    [
      "program",
      "import {main as run} from './program.mjs'; export function main(){}",
      "IMPORT_SOURCE",
    ],
    [
      "test",
      "import {x} from 'node:fs';export function main(){}",
      "IMPORT_SOURCE",
    ],
    [
      "test",
      "import * as all from './program.mjs';export function main(){}",
      "IMPORT_FORM",
    ],
    [
      "test",
      "import run from './program.mjs';export function main(){}",
      "IMPORT_FORM",
    ],
    [
      "test",
      "import {selectPapers} from './program.mjs';export function main(){}",
      "UNKNOWN_EXPORT",
    ],
    ["check", "export function main( {}", "SYNTAX"],
    [
      "check",
      "import {toString} from './program.mjs';export function main(){}",
      "UNKNOWN_EXPORT",
    ],
  ];
  for (const [entry, source, code] of invalid) {
    await assert.rejects(
      tools.skill_learn.call({ ...draft, priorId: prior.id, [entry]: source }),
      (error) => {
        assert.ok(error instanceof SkillModuleError);
        assert.equal(error.diagnostic.file, entry + ".mjs");
        assert.equal(error.diagnostic.code, code);
        return true;
      },
    );
  }
  assert.equal(core.s.all("skill").length, 1);
  const stored = core.s.need(prior.id);
  assert.equal(stored.revision, prior.revision);
  assert.equal(stored.hash, prior.hash);
  const next = core.skills.learn("main", draft, prior.id);
  assert.equal(next.version, 2);
});

test("Web reports one-based source coordinates without executing or saving invalid drafts", async (t) => {
  const { url, core } = await setup(t);
  const skill = {
    ...draft,
    program:
      "throw new Error('should never execute'); export function main(){}",
    test: "\nimport { missing } from './program.mjs';\nexport function main(){}",
  };
  const res = await fetch(url + "/actions", {
    method: "POST",
    headers: { "x-suo": "1", "content-type": "application/json" },
    body: JSON.stringify({ op: "skill.add", args: { skill } }),
  });
  assert.equal(res.status, 422);
  const reply = (await res.json()) as any;
  assert.match(reply.message, /test.mjs:2:10.*missing/);
  assert.deepEqual(reply.diagnostic, {
    code: "UNKNOWN_EXPORT",
    file: "test.mjs",
    line: 2,
    column: 10,
    message: reply.diagnostic.message,
  });
  assert.equal(core.s.all("skill").length, 0);
});
