const MAX_IDENTIFIERS = 160;
const MAX_LINE = 160;
const MAX_SPAN = 200;

const SPAN = /`([^`\n]+)`/g;
const URL = /https?:\/\/[^ \t\r\n\f\v`'"<>)\]）」]+/g;
const ASCII_SPACE = /[ \t\r\n\f\v]/;
const URL_TAIL = /[.,;:。，；：]+$/;

export interface IdentifierMention {
  value: string;
  line: string;
}

export function looksLikeHandle(value: string): boolean {
  const len = Array.from(value).length;
  if (len < 2 || len > MAX_SPAN || ASCII_SPACE.test(value)) return false;
  if (/^[0-9a-f]{7,40}$/.test(value) && /[0-9]/.test(value)) return true;
  return (
    /[/:]/.test(value) ||
    /[0-9]{3,}/.test(value) ||
    /^[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)+$/.test(value)
  );
}

export function extractIdentifiers(
  text: string,
  max = MAX_IDENTIFIERS,
): IdentifierMention[] {
  const seen = new Map<string, IdentifierMention>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const values = [
      ...Array.from(line.matchAll(SPAN), (match) => match[1].trim()),
      ...Array.from(line.matchAll(URL), (match) =>
        match[0].replace(URL_TAIL, ""),
      ),
    ];
    for (const value of values) {
      if (!looksLikeHandle(value)) continue;
      const chars = Array.from(line);
      seen.delete(value);
      seen.set(value, {
        value,
        line:
          chars.length > MAX_LINE
            ? `${chars.slice(0, MAX_LINE - 1).join("")}…`
            : line,
      });
    }
  }
  const all = Array.from(seen.values());
  return all.slice(Math.max(0, all.length - max));
}

export function compactionInstructions(options: {
  messages: Array<{ text: string }>;
  commitments?: Array<{ title?: string; next?: string }>;
  tasks?: Array<{
    title?: string;
    status?: string;
    progress?: string;
    question?: string;
  }>;
}): string | undefined {
  const sections: string[] = [];
  const activeWork: string[] = [];
  for (const item of options.commitments ?? []) {
    if (!item.title) continue;
    activeWork.push(
      `- Commitment: ${item.title}${item.next ? ` (next: ${item.next})` : ""}`,
    );
  }
  for (const task of options.tasks ?? []) {
    if (!task.title || !task.status) continue;
    if (!["queued", "running", "waiting_input"].includes(task.status)) continue;
    activeWork.push(
      `- Task [${task.status}]: ${task.title}${task.question ? ` (question: ${task.question})` : task.progress ? ` (${task.progress})` : ""}`,
    );
  }
  if (activeWork.length) {
    sections.push(
      `Preserve all active commitments and open tasks at the top of the summary so work continues without restarting:\n${activeWork.join("\n")}`,
    );
  }
  const combined = options.messages.map((m) => m.text).join("\n");
  const ids = extractIdentifiers(combined);
  if (ids.length) {
    sections.push(
      `Preserve exact identifiers (paths, branches, commits, IDs, URLs) that belong to ongoing work:\n<identifiers>\n${ids.map((id) => `- \`${id.value}\` — ${id.line}`).join("\n")}\n</identifiers>`,
    );
  }
  return sections.length ? sections.join("\n\n") : undefined;
}
