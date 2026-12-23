import { Problem, digest, ensure, type Store } from "./index.ts";

const retentionMs = 24 * 60 * 60 * 1000;

interface RequestRow {
  hash: string;
  response: string | null;
  at: number;
}

/**
 * Run an async handler at most once per key. The pending claim is committed
 * before the handler starts, so concurrent duplicate requests are rejected
 * instead of executing twice. Pending rows remain pending after a crash: the
 * caller must reuse the key or choose a new one, never silently repeat effects.
 */
export async function idempotent<T>(
  store: Store,
  key: string,
  body: unknown,
  run: () => Promise<T>,
): Promise<T> {
  const normalized = "http:" + key;
  const hash = digest(body);
  const now = Date.now();
  const cached = store.tx(() => {
    store.db
      .prepare("DELETE FROM requests WHERE at<?")
      .run(now - retentionMs);
    const row = store.db
      .prepare("SELECT hash,response,at FROM requests WHERE key=?")
      .get(normalized) as RequestRow | undefined;
    if (row) {
      ensure(row.hash === hash, "请求编号冲突", 409);
      if (row.response !== null) return JSON.parse(row.response) as T;
      throw new Problem("请求处理中", 409);
    }
    store.db
      .prepare("INSERT INTO requests (key,hash,response,at) VALUES (?,?,NULL,?)")
      .run(normalized, hash, now);
    return undefined;
  });
  if (cached !== undefined) return cached;
  try {
    const result = await run();
    store.db
      .prepare("UPDATE requests SET response=?,at=? WHERE key=?")
      .run(JSON.stringify(result ?? null), Date.now(), normalized);
    return result;
  } catch (error) {
    store.db.prepare("DELETE FROM requests WHERE key=?").run(normalized);
    throw error;
  }
}
