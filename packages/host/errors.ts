import { Problem } from "../storage/index.ts";

export function sshConnectionError(stderr: string, code: number | null) {
  const text = stderr.trim();
  if (
    /Could not resolve hostname|Name or service not known|nodename nor servname|Temporary failure in name resolution/i.test(
      text,
    )
  )
    return new Problem("Cannot resolve SSH host name; check the host address and network");
  if (/Permission denied|publickey|Authentication failed/i.test(text))
    return new Problem("SSH authentication failed; check ~/.ssh/config and ssh-agent", 403);
  if (
    /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|host key/i.test(
      text,
    )
  )
    return new Problem("Remote host key verification failed; connection refused", 403);
  if (
    /python3[^\n]*(?:not found|No such file)|python3: command not found|python3: not found/i.test(
      text,
    ) ||
    code === 127
  )
    return new Problem("Remote host is missing python3; SSH workspaces need python3 for the remote agent");
  if (/timed out|Timeout|Connection closed by/i.test(text) || code === 124)
    return new Problem("SSH host connection timed out", 503);
  if (/Connection refused/i.test(text))
    return new Problem("SSH host refused the connection; check host and port");
  const detail = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join(" ")
    .slice(0, 300);
  return new Problem(detail ? `SSH connection failed: ${detail}` : "SSH connection failed");
}
