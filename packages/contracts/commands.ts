import { permissionValues } from "./permissions.ts";
type Audience = "cli" | "web";
type Command = [name: string, parameters: string, description: string];
type Group = { title: string; only?: Audience; entries: Command[] };

const groups: Group[] = [
  {
    title: "常用命令",
    entries: [
      ["/help", "", "查看命令和用法"],
      ["/status", "", "查看当前助手、时区和排队情况"],
      ["/stop", "", "停止当前回复，服务继续运行"],
      ["/doctor", "", "检查助手和工具的可用情况"],
      [
        "/permissions",
        `[${permissionValues.join("|")}]`,
        "查看可用工具或更改当前聊天的权限模式",
      ],
    ],
  },
  {
    title: "交互模式",
    only: "cli",
    entries: [
      ["/steer", "<内容>", "向当前回复补充指令，回复结束后转为下一条消息"],
      ["/exit", "", "退出交互模式，服务继续运行"],
    ],
  },
  {
    title: "聊天管理",
    only: "web",
    entries: [
      ["/chat new", "[标题]", "新建聊天"],
      ["/chat list", "", "列出聊天"],
      ["/chat open", "<聊天>", "切换聊天"],
      ["/chat fork", "[消息编号或 blank] [标题]", "从消息分叉或创建空白分叉"],
      ["/chat rename", "<聊天> <新标题>", "重命名聊天"],
      ["/chat pin", "<聊天>", "切换置顶状态"],
      ["/chat archive", "<聊天>", "归档聊天"],
      ["/chat restore", "<聊天>", "恢复聊天"],
      ["/chat delete", "<聊天>", "删除聊天及记录"],
    ],
  },
  {
    title: "助手和设置",
    entries: [
      ["/agent list", "", "列出可用助手和模型"],
      ["/agent use", "<助手>", "切换到列表中的助手"],
      ["/model set", "pi <服务商/模型>", "切换直连模型"],
      ["/config get", "[设置项]", "查看设置"],
      ["/config set", "<设置项> <值>", "修改设置"],
    ],
  },
  {
    title: "项目",
    entries: [
      ["/project list", "", "列出项目"],
      [
        "/project default",
        "[directory <目录> | quota <MB>]",
        "查看默认项目或更改目录和空间配额",
      ],
      ["/project open", "<项目> [聊天名称]", "在项目中新建聊天"],
      ["/project add", "<名称>", "新建项目"],
      ["/project bind", "<项目> <目录>", "授权项目访问本机目录"],
    ],
  },
  {
    title: "聊天记录和记忆",
    entries: [
      ["/search", "<关键词>", "搜索当前聊天"],
      ["/context", "", "查看最近一次回复的上下文来源"],
      ["/compact", "", "压缩聊天上下文，保留原文"],
      ["/clear", "", "从空白上下文继续，保留聊天记录"],
      ["/memory list", "", "列出当前聊天可见的记忆"],
      ["/memory forget", "<记忆>", "忘记指定记忆"],
    ],
  },
  {
    title: "任务和日程",
    entries: [
      ["/task list", "", "列出任务"],
      ["/task show", "<任务>", "查看任务详情"],
      ["/task cancel", "<任务>", "取消任务"],
      ["/task send", "<任务> <要求>", "向任务补充要求或答复问题"],
      ["/task continue", "<任务> [要求]", "保留进度继续执行"],
      ["/task retry", "<任务>", "重新派遣任务"],
      ["/remind", "<YYYY-MM-DDTHH:mm> <内容>", "设置一次提醒"],
      ["/schedule list", "", "列出日程"],
    ],
  },
  {
    title: "行为树和技能",
    entries: [
      ["/rule list", "", "列出规则"],
      ["/rule test", "<规则>", "模拟规则"],
      ["/rule enable", "<规则>", "启用规则"],
      ["/rule disable", "<规则>", "暂停规则"],
      ["/rule rollback", "<规则> <版本号>", "恢复指定版本的规则"],
      ["/skill list", "", "列出技能"],
      ["/skill show", "<技能>", "查看技能详情"],
      ["/skill approve", "<技能>", "批准待审核的技能"],
      ["/skill enable", "<技能>", "启用技能"],
      ["/skill disable", "<技能>", "停用技能"],
      ["/skill rollback", "<技能> [版本号]", "恢复到之前的技能版本"],
      ["/evolve", "[memory|skill|tree]", "立即总结记忆、提炼技能或演化行为树"],
    ],
  },
  {
    title: "外部工具和审批",
    entries: [
      ["/mcp list", "", "列出外部连接"],
      ["/mcp add", "", "查看如何在 Web 中添加连接"],
      ["/mcp test", "<连接>", "测试连接并查找工具"],
      ["/mcp disable", "<连接>", "停用连接"],
      ["/approvals", "", "列出待审批的操作"],
      ["/approve", "<审批编号> [once|session|project]", "批准一次，或在此聊天、此项目持续允许"],
      ["/deny", "<审批编号>", "拒绝一次操作"],
    ],
  },
];

export const commands = groups.flatMap(({ entries }) =>
  entries.map(([name]) => name),
);

export function slashEntries(audience: Audience): Command[] {
  return groups
    .filter(({ only }) => !only || only === audience)
    .flatMap(({ entries }) => entries);
}

export function slashHelp(audience: Audience) {
  return groups
    .filter(({ only }) => !only || only === audience)
    .map(({ title, entries }) => {
      const lines = entries.map(([name, parameters, description]) => {
        const usage = parameters ? `${name} ${parameters}` : name;
        return `  ${usage}  ·  ${description}`;
      });
      return [title, ...lines].join("\n");
    })
    .join("\n\n");
}
