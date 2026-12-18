export const personalSkill = {
  title: "整理待办",
  description: "整理待办事项的标题",
  program: `export function main({title}) {
    if (!title?.trim()) return {status: 'needs_input', reason:'请补充事项'}
    return {status:'ok', data:{事项:title.trim()}}
  }`,
  test: `import {main as run} from './program.mjs'
  export function main(){return run({title:' 看书 '}).data.事项==='看书'}`,
  check: `export function main({result}){return Boolean(result.data.事项)}`,
  examples: [
    {
      input: { title: " 读书 " },
      expected: { status: "ok", data: { 事项: "读书" } },
    },
  ],
};
