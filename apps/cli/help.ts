import { directoryPermission as labels } from "../../packages/contracts/workspace.ts";
import { slashHelp } from "../../packages/contracts/commands.ts";

export const webCommand = "web";
export const stopCommand = "server stop";
export const statusCommand = "server status";
const flags = ["--help", "-h"];

const helpForms = new Set([
  "/help",
  ...flags,
  ...[webCommand, "server", stopCommand, statusCommand].flatMap((command) =>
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
  npm run suo                    进入主对话的交互模式
  npm run suo -- "<消息>"        发送一条消息
  npm run suo -- "<斜杠命令>"    执行一次命令
  npm run suo -- ${flags[0]}          查看本地帮助
  npm run suo -- ${flags[1]}              查看本地帮助（简写）

服务管理（在终端执行）
  npm start                      启动服务，按 Ctrl+C 停止
  npm run suo -- ${webCommand}             查看 Web 地址
  npm run suo -- ${statusCommand}   检查服务状态
  npm stop                       停止空闲服务
  npm run suo -- ${stopCommand}     停止空闲服务，等同于 npm stop

示例
  npm run suo -- "今天有哪些任务？"
  npm run suo -- /task list
  npm run suo -- /config get timezone

目录审批时，输入 y ${labels.once}，b ${labels.bind}，回车${labels.deny}。
交互模式可直接输入下列命令。需要确认的操作请在交互模式执行。
<参数> 必填，[参数] 可选。输入 //help 可把 /help 作为普通消息发送。

${slashHelp("cli")}`;
}
