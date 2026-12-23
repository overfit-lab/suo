import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";

type Experience = { runId: string; actions: string[] };

export function experiences(state: Item, ids: string[]) {
  const visible = new Set(ids);
  const previous: Experience[] = state.curated ?? [];
  const curated = new Map(
    previous
      .filter(({ runId }) => visible.has(runId))
      .map(({ runId, actions }) => [runId, actions]),
  );
  const pending = [...visible].filter((id) => !curated.has(id));
  return { curated, pending };
}

export function curate(store: Store, state: Item, ids: string[], now: number) {
  if (store.get(state.id)?.revision !== state.revision) return;
  const { curated, pending } = experiences(state, ids);
  if (!pending.length) return;
  for (const id of pending) curated.set(id, []);
  const rows = store.db
    .prepare(
      `SELECT json_extract(payload,'$.runId') AS runId,
            json_extract(payload,'$.title') AS tool,
            json_extract(payload,'$.status') AS outcome, count(*) AS total
     FROM items WHERE kind='operation' AND conversation=?
       AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?))
     GROUP BY runId, tool, outcome ORDER BY total DESC`,
    )
    .all(state.conversationId, JSON.stringify(pending));
  for (const { runId, tool, outcome, total } of rows) {
    const actions = curated.get(String(runId));
    if (actions && actions.length < 6)
      actions.push(`${tool}:${outcome} ×${total}`.slice(0, 80));
  }
  store.patch(state.id, {
    curated: [...curated].map(([runId, actions]) => ({ runId, actions })),
    curatedAt: now,
  });
}
