import type { Session } from "./options.ts";

export interface AgentResumeCapabilities {
  readonly loadSession?: boolean;
  readonly sessionCapabilities?: { readonly resume?: object };
}

export interface ResumeRequest {
  method: "session/resume" | "session/load";
  params: Record<string, unknown>;
}

export type ResumeFailure = "aborted" | "incompatible" | "transient";

const incompatibleMessage =
  /expired|not found|unknown session|no such session|invalid session|already (?:closed|exists)|unsupported|not supported|does not support|cancelled|canceled/i;
const transientMessage =
  /timeout|timed out|temporar|unavailable|disconnected|connection|econn|epipe|spawn|broken pipe|socket/i;

/**
 * 区分可回退的会话失效与需要保留现场的瞬时故障。恢复失败时：
 * 过期、不存在或协议不支持属于不兼容；取消、断连、超时和未知错误属于瞬时。
 */
export function classifyResumeFailure(
  error: unknown,
  signal?: AbortSignal,
): ResumeFailure {
  if (signal?.aborted) return "aborted";
  const value = error as { code?: unknown; message?: unknown; cause?: unknown };
  const message = [value?.message, value?.cause instanceof Error ? value.cause.message : value?.cause]
    .filter((item) => typeof item === "string")
    .join(" ");
  const code = typeof value?.code === "number" ? value.code : undefined;
  if (code === -32800) return "aborted";
  if (code === -32002 || code === -32601 || code === -32602)
    return "incompatible";
  if (incompatibleMessage.test(message)) return "incompatible";
  if (transientMessage.test(message)) return "transient";
  return "transient";
}

export async function tryResumeSession(
  request: (
    method: ResumeRequest["method"],
    params: Record<string, unknown>,
  ) => Promise<Session>,
  capabilities: AgentResumeCapabilities | undefined,
  previous: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Session | undefined> {
  const methods: ResumeRequest["method"][] = [];
  if (capabilities?.sessionCapabilities?.resume) methods.push("session/resume");
  if (capabilities?.loadSession) methods.push("session/load");
  for (const method of methods) {
    try {
      const state = await request(method, { ...payload, sessionId: previous });
      return { ...state, sessionId: previous };
    } catch (error) {
      const failure = classifyResumeFailure(error, signal);
      if (failure === "aborted") throw signal.reason ?? error;
      if (failure === "transient") throw error;
    }
  }
  return undefined;
}
