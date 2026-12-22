const severity = [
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
export type Effect = (typeof severity)[number];
export function strongest(effects: Effect[]): Effect {
  return effects.reduce<Effect>(
    (result, next) =>
      severity.indexOf(next) > severity.indexOf(result) ? next : result,
    "read",
  );
}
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
export function credentialPath(path: string) {
  if (/(?:^|[\\/])\.(?:ssh|aws|gnupg|kube|azure)(?:[\\/]|$)/i.test(path))
    return true;
  return /(?:^|[\\/=:])(?:\.(?:env(?:\.[\w-]+)?|netrc|git-credentials|harness_env|pypirc|npmrc|credentials\.json)|id_(?:rsa|dsa|ed25519|ecdsa)|(?:credentials|secrets?)\.(?:json|ya?ml|toml|ini|cfg|conf|env|txt|xml|plist|properties)|[^\\/]+\.(?:key|pem|pfx|p12|kdbx|env)|\.codex[\\/]auth\.json|gh[\\/]hosts\.yml|\.docker[\\/]config\.json)(?:$|[\s"'`),;])/i.test(
    path,
  );
}
export function namedEffect(name: string): Effect {
  const verb = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./:-]/g, " ");
  if (/\b(login|log in|sign in|oauth)\b|登录/i.test(verb)) return "login";
  if (/\b(credential[s]?|password|secret|token)\b|凭据|密码/i.test(verb))
    return "credentials";
  if (/\b(pay|payment|purchase|checkout|transfer)\b|付款|支付/i.test(verb))
    return "pay";
  if (/\b(publish|deploy|release)\b|发布|部署/i.test(verb)) return "publish";
  if (
    /\b(send|email|post|push|forward|webhook|submit|upload)\b|发送|提交|上传/i.test(
      verb,
    )
  )
    return "send";
  if (/\b(delete|remove|rm|unlink|trash|erase|drop)\b|删除|清空/i.test(verb))
    return "delete";
  if (/\b(read|get|list|search|inspect|view|fetch|lookup)\b/i.test(verb))
    return "read";
  return "change";
}
export function applicationEffect(
  tool: {
    remote: string;
    annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean };
  },
  args: Record<string, unknown>,
) {
  const effects = [namedEffect(tool.remote)];
  if (tool.annotations?.destructiveHint) effects.push("delete");
  if (
    Object.entries(args).some(
      ([key, value]) =>
        /path|file|dir/i.test(key) &&
        typeof value === "string" &&
        credentialPath(value),
    )
  )
    effects.push("credentials");
  const effect = strongest(effects);
  return tool.annotations?.readOnlyHint && effect === "change"
    ? "read"
    : effect;
}
