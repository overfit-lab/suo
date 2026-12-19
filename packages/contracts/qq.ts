export const QQ_OPENID_MAX_LENGTH = 128;
export const QQ_OPENID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const QQ_ALLOWED_USERS_LIMIT = 200;

export interface QqUnauthorizedOpenid {
  openid: string;
  receivedAt: number;
}

export function qqAllowedUsersError(entries: readonly string[]): string | null {
  if (entries.length > QQ_ALLOWED_USERS_LIMIT)
    return `最多添加 ${QQ_ALLOWED_USERS_LIMIT} 个 openid`;
  const seen = new Set<string>();
  for (const raw of entries) {
    const entry = raw.trim();
    if (!entry) return "openid 不能为空";
    if (entry.length > QQ_OPENID_MAX_LENGTH || !QQ_OPENID_PATTERN.test(entry))
      return "openid 格式无效";
    if (seen.has(entry)) return `openid 重复：${entry}`;
    seen.add(entry);
  }
  return null;
}

export function normalizeQqAllowedUsers(entries: readonly string[]): string[] {
  const error = qqAllowedUsersError(entries);
  if (error) throw new Error(error);
  return entries.map((entry) => entry.trim());
}

export function addQqAllowedUser(
  users: readonly string[],
  raw: string,
): { users: string[]; error?: string } {
  const entry = raw.trim();
  if (!entry) return { users: [...users], error: "openid 不能为空" };
  const next = [...users, entry];
  const error = qqAllowedUsersError(next);
  if (error) return { users: [...users], error };
  return { users: next };
}

export function removeQqAllowedUser(
  users: readonly string[],
  index: number,
): string[] {
  return users.filter((_, position) => position !== index);
}
