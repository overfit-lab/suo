import { replySeparator } from "../contracts/events.ts";
import type { Request } from "./index.ts";

export function replyOutput(delta?: Request["delta"]) {
  let text = "";
  return {
    get text() {
      return text;
    },
    append(chunk: string, startsReply = false) {
      if (!chunk) return;
      const first = !text || startsReply;
      const next = text && first ? replySeparator + chunk : chunk;
      text += next;
      delta?.(next, first);
    },
  };
}
