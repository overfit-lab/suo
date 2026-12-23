export const effectIds = [
  "read",
  "change",
  "irreversible",
  "delete",
  "send",
  "publish",
  "pay",
  "credentials",
  "login",
] as const;

export type Effect = (typeof effectIds)[number];

export const effectTitles: Record<Effect, string> = {
  read: "查看文件或信息",
  change: "修改文件或运行命令",
  delete: "删除文件或数据",
  send: "对外发送或推送",
  publish: "发布内容",
  pay: "付款",
  credentials: "访问凭据",
  irreversible: "执行需要确认的操作",
  login: "登录账户",
};

export const effectRanks: Record<Effect, number> = {
  read: 0,
  change: 1,
  irreversible: 2,
  delete: 3,
  send: 4,
  publish: 5,
  pay: 6,
  credentials: 7,
  login: 8,
};

export function strongestEffect(effects: readonly Effect[]): Effect {
  return effects.reduce<Effect>(
    (result, next) =>
      effectRanks[next] > effectRanks[result] ? next : result,
    "read",
  );
}
