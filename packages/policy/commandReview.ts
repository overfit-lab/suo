import { resolveUtilityModel } from "../context/modelSettings.ts";
import type { ActionIntent, RunContext } from "../contracts/run.ts";
import type { Effect } from "./effects.ts";
import type { PolicyHost } from "./types.ts";

export interface CommandReviewResult {
  verdict: "allow" | "ask";
  reason?: string;
}

const COMMAND_REVIEW_SYSTEM_PROMPT = [
  "你是一名保守的命令行安全预审员。规则引擎未能自动放行一条 shell 命令，你需要评估它是否可以安全自动执行。",
  "仅输出一个 JSON 对象，格式为：{\"verdict\":\"allow\"|\"ask\",\"reason\":\"简短中文理由\"}。",
  "判定标准：",
  "- 仅当命令属于工作区内的常规、可逆开发或查询操作（例如运行测试、构建、代码检查、查看状态、清理构建产物等），且无破坏性删除源码、无访问凭据/密钥、无修改工作区外文件、无外部发送/发布、无系统级变更时，才返回 \"allow\"。",
  "- 只要存在删除重要文件、强制推送/重置（如 git push --force、git reset --hard）、修改工作区外路径、读写密钥/环境变量、对外发送数据、安装或修改系统配置、或命令意图不明/经过混淆，一律返回 \"ask\"。",
  "- 拿不准时始终返回 \"ask\"。",
].join("\n");

const BLOCKED_EFFECTS: ReadonlySet<Effect> = new Set([
  "credentials",
  "login",
  "irreversible",
  "pay",
]);

const MAX_COMMAND_CHARS = 1200;

export function parseCommandReview(raw: string): CommandReviewResult {
  const trimmed = raw.trim();
  if (!trimmed) return { verdict: "ask" };
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return { verdict: "ask" };
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as Record<
      string,
      unknown
    >;
    const verdict = parsed.verdict === "allow" ? "allow" : "ask";
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim().slice(0, 160)
        : undefined;
    return { verdict, ...(reason ? { reason } : {}) };
  } catch {
    return { verdict: "ask" };
  }
}

export async function reviewShellCommand(
  work: PolicyHost,
  run: RunContext,
  intent: ActionIntent,
  effect: Effect,
  signal: AbortSignal,
): Promise<CommandReviewResult | null> {
  if (!intent.command || BLOCKED_EFFECTS.has(effect)) return null;
  if (!work.runtime?.completeUtility) return null;
  const prefs = work.s.prefs();
  if (prefs["agent.utilityReview"] !== "on") return null;

  const conversation = run.conversationId
    ? work.s.get(run.conversationId)
    : undefined;
  const fallbackBackend =
    (typeof conversation?.backend === "string" && conversation.backend) ||
    prefs["agent.default"] ||
    "";
  const utilityBackend = resolveUtilityModel(prefs, fallbackBackend);
  if (!utilityBackend) return null;

  const lines = [
    `命令：${intent.command.slice(0, MAX_COMMAND_CHARS)}`,
    `规则分级：${effect}`,
    ...(run.workspace?.root ? [`工作区：${run.workspace.root}`] : []),
    ...(intent.targets.length
      ? [
          `涉及目标：${intent.targets
            .slice(0, 12)
            .map((t) => `${t.kind}:${t.value}${t.effect ? `(${t.effect})` : ""}`)
            .join(", ")}`,
        ]
      : []),
  ];

  try {
    const raw = await work.runtime.completeUtility({
      backend: utilityBackend,
      systemPrompt: COMMAND_REVIEW_SYSTEM_PROMPT,
      input: lines.join("\n"),
      maxTokens: 128,
      timeoutMs: 10_000,
      signal,
    });
    if (!raw) return null;
    return parseCommandReview(raw);
  } catch {
    return null;
  }
}
