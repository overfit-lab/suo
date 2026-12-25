export {
  effectIds,
  effectTitles,
  strongestEffect,
  type Effect,
} from "../contracts/effects.ts";
import { strongestEffect, type Effect } from "../contracts/effects.ts";
import { credentialPath } from "../shared/paths.ts";

export { credentialPath } from "../shared/paths.ts";

const LEADING_READ_VERB =
  /^(?:read|get|list|search|inspect|view|fetch|lookup|check|count|describe|show|query|find|stat)\b/i;

export function namedEffect(name: string): Effect {
  const verb = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./:-]/g, " ")
    .trim();
  if (LEADING_READ_VERB.test(verb)) return "read";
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
  return "change";
}

export function applicationEffect(
  tool: {
    remote: string;
    annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean };
  },
  args: Record<string, unknown>,
): Effect {
  const touchesCredentials = Object.entries(args).some(
    ([key, value]) =>
      /path|file|dir/i.test(key) &&
      typeof value === "string" &&
      credentialPath(value),
  );
  if (touchesCredentials) return "credentials";
  if (tool.annotations?.readOnlyHint && !tool.annotations?.destructiveHint) {
    return "read";
  }
  const effects: Effect[] = [namedEffect(tool.remote)];
  if (tool.annotations?.destructiveHint) effects.push("delete");
  return strongestEffect(effects);
}
