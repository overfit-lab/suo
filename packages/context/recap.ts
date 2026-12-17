import { textTokens } from "./tokens.ts";
import { createHash } from "node:crypto";
import { digest, type Store } from "../storage/index.ts";
import type { Message } from "../contracts/index.ts";

// A rolling fingerprint of exactly the rows visible to the model, including
// resolved references. Rewinds, topic moves and withdrawals invalidate it.
export function historyFor<T extends { id: string }>(
  s: Store,
  current: Message,
  after: number,
  render: (row: Message) => T,
  window?: number,
) {
  const {
    chat,
    id,
    meta: { topic },
  } = current;
  const key = "recap_" + digest([chat, topic]);
  const read = (from: number, through?: number) =>
    s.history(chat, topic, id, from, through);
  const signature = (through: number) => {
    const hash = createHash("sha256");
    for (const row of read(after, through))
      hash.update(JSON.stringify(render(row)));
    return hash.digest("hex");
  };
  let cached = window ? s.get(key) : undefined;
  if (
    cached &&
    (cached.after !== after || cached.signature !== signature(cached.through))
  ) {
    s.del(key);
    cached = undefined;
  }
  const history: T[] = [];
  let remaining = window;
  for (const row of read(cached?.through ?? after)) {
    const info = render(row);
    history.push(info);
    if (remaining === undefined) {
      if (history.length >= 25) break;
    } else {
      remaining -= textTokens(JSON.stringify(info));
      if (remaining <= 0) break;
    }
  }
  history.reverse();
  // Only completed summaries of history enter storage. Validate the prefix
  // again in case the user changed it while the model was working.
  const save = (last: string, text: string) => {
    const end = history.findIndex((row) => row.id === last);
    const source = s.findMessage(last);
    if (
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
  return { history, earlier: cached?.text as string | undefined, save };
}
