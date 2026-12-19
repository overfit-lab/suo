import type { historyScope } from "./topics.ts";
import { textTokens } from "./tokens.ts";
import { createHash } from "node:crypto";
import { digest, type Store } from "../storage/index.ts";
import type { Message } from "../contracts/index.ts";

// A rolling fingerprint of exactly the rows visible to the model, including
// resolved references. Rewinds, topic moves and withdrawals invalidate it.
export function historyFor<T extends { id: string }>(
  s: Store,
  current: Message,
  scope: ReturnType<typeof historyScope>,
  after: number,
  render: (row: Message) => T,
  window?: number,
) {
  const { chat, id } = current;
  const key = "recap_" + digest([chat, scope.key]);
  function* read(from: number, through?: number, exclude = id) {
    for (const row of s.history(chat, exclude, from, through))
      if (scope.includes(row.meta.topic)) yield row;
  }
  const signature = (through: number, exclude = id, steerRun?: string) => {
    const hash = createHash("sha256");
    for (const row of read(after, through, exclude))
      if (!steerRun || row.meta.steerRun !== steerRun)
        hash.update(JSON.stringify(render(row)));
    return hash.digest("hex");
  };
  let cached = s.get(key);
  if (
    cached &&
    (cached.after !== after || cached.signature !== signature(cached.through))
  ) {
    s.del(key);
    cached = undefined;
  }
  const history: T[] = [];
  const positions = new Map<string, number>();
  let remaining = window && window > 0 ? window : 24000;
  let omitted = false;
  for (const row of read(cached?.through ?? after)) {
    if (remaining <= 0) {
      omitted = true;
      break;
    }
    const info = render(row);
    history.push(info);
    positions.set(row.id, row.seq);
    remaining -= textTokens(JSON.stringify(info));
  }
  history.reverse();
  // Only completed summaries of history enter storage. Validate the prefix
  // again in case the user changed it while the model was working.
  const save = (last: string, text: string) => {
    const end = history.findIndex((row) => row.id === last);
    const source = s.findMessage(last);
    if (
      omitted ||
      end < 0 ||
      !source ||
      (cached && cached.signature !== signature(cached.through))
    )
      return;
    const through = source.seq;
    let i = end;
    for (const row of read(cached?.through ?? after, through)) {
      if (i < 0) break;
      if (JSON.stringify(render(row)) !== JSON.stringify(history[i--])) return;
    }
    if (i < 0)
      s.put(
        "recap",
        { chat, after, through, text, signature: signature(through) },
        key,
      );
  };
  return {
    timeline: {
      scope: scope.key,
      signature,
      positions,
      after: cached?.through ?? after,
    },
    history,
    omitted,
    earlier: cached?.text as string | undefined,
    save,
  };
}
