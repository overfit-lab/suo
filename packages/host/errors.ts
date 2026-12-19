import { Problem } from "../storage/index.ts";

export function sshConnectionError(stderr: string, code: number | null) {
  const text = stderr.trim();
  if (
    /Could not resolve hostname|Name or service not known|nodename nor servname|Temporary failure in name resolution/i.test(
      text,
    )
  )
    return new Problem("无法解析 SSH 主机名，请检查主机地址和网络连接");
  if (/Permission denied|publickey|Authentication failed/i.test(text))
    return new Problem("SSH 认证失败，请检查 ~/.ssh/config 与 ssh-agent", 403);
  if (
    /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|host key/i.test(
      text,
    )
  )
    return new Problem("远端主机密钥校验失败，已拒绝连接", 403);
  if (
    /python3[^\n]*(?:not found|No such file)|python3: command not found|python3: not found/i.test(
      text,
    ) ||
    code === 127
  )
    return new Problem("远端主机缺少 python3，SSH 工作区需要 python3 运行远端代理");
  if (/timed out|Timeout|Connection closed by/i.test(text) || code === 124)
    return new Problem("连接 SSH 主机超时", 503);
  if (/Connection refused/i.test(text))
    return new Problem("SSH 主机拒绝连接，请检查主机地址和端口");
  const detail = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join(" ")
    .slice(0, 300);
  return new Problem(detail ? `SSH 连接失败：${detail}` : "SSH 连接失败");
}
