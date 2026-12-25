import type { SchedulerHost } from "./types.ts";
import { saveEntry } from "./entries.ts";

export function schedule(
  this: SchedulerHost,
  conversationId: string,
  title: string,
  when: string | number,
  repeat = "once",
  zone = this.s.prefs().timezone,
) {
  return saveEntry(
    this.s,
    conversationId,
    { title, at: when, repeat, zone },
    "owner",
  );
}
