import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const { main } = await import(`./${process.argv[2]}.mjs`);
if (typeof main !== "function") throw new Error("技能需要导出 main 函数");
const result = await main(input.value);
process.stdout.write(JSON.stringify(result));
