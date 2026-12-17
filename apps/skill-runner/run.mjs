import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const { main } = await import(`./${process.argv[2]}.mjs`);
if (typeof main !== "function") throw new Error("技能需要导出 main 函数");
const result = Array.isArray(input.batch)
  ? await Promise.all(input.batch.map((item) => main(item)))
  : await main(input.value);
process.stdout.write(JSON.stringify(result));
