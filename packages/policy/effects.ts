export {
  effectIds,
  effectTitles,
  strongestEffect,
  type Effect,
} from "../contracts/effects.ts";
import { strongestEffect, type Effect } from "../contracts/effects.ts";
import { credentialPath } from "./paths.ts";

export { credentialPath } from "./paths.ts";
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
  const effect = strongestEffect(effects);
  return tool.annotations?.readOnlyHint && effect === "change"
    ? "read"
    : effect;
}
