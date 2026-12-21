import type { Life } from "../core/life.ts";
import { saveEntry } from "./entries.ts";

export function schedule(
  this: Life,
  chat: string,
  title: string,
  when: string | number,
  repeat = "once",
  zone = this.s.prefs().timezone,
) {
  return saveEntry(this.s, chat, { title, at: when, repeat, zone }, "owner");
}
