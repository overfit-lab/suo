import { slashHelp } from "../../packages/contracts/commands.ts";

export const startCommand = "start";
export const stopCommand = "stop";
export const stopLearningCommand = "stop --learning";
export const statusCommand = "status";
export const webCommand = "web";
const flags = ["--help", "-h"];

const helpForms = new Set([
  "/help",
  ...flags,
  ...[startCommand, stopCommand, statusCommand, webCommand].flatMap((command) =>
    flags.map((flag) => `${command} ${flag}`),
  ),
]);

export function showHelp(input: string) {
  if (!helpForms.has(input) && !input.startsWith("/help ")) return false;
  console.log(cliHelp());
  return true;
}

function cliHelp() {
  return `梭 · Suo 命令行帮助

用法
  suo                      进入主对话的交互模式
  suo "<消息>"             发送一条消息
  suo "<斜杠命令>"         执行一次命令
  suo ${flags[0]}               查看本地帮助
  suo ${flags[1]}                   查看本地帮助（简写）

服务管理
  suo ${startCommand}                后台启动服务并显示 Web 地址
  suo ${startCommand} -f             前台启动服务，按 Ctrl+C 停止
  suo ${statusCommand}               检查服务和后台学习状态
  suo ${stopLearningCommand}      停止当前后台学习，保持服务运行
  suo ${webCommand}                  查看 Web 地址
  suo ${stopCommand}                 停止后台服务

示例
  suo "今天有哪些任务？"
  suo /task list
  suo /config get timezone

交互模式可直接输入下列命令。需要确认的操作请在交互模式执行。
<参数> 必填，[参数] 可选。输入 //help 可把 /help 作为普通消息发送。

${slashHelp("cli")}`;
}
