import { contextLimits } from "./limits.ts";
import { formatCurrentTime } from "./time.ts";
import { bytesPerToken, textTokens } from "./tokens.ts";
import type { TurnContext } from "./assembly.ts";

export type ContextSectionId =
  | "system"
  | "userInstructions"
  | "now"
  | "workspace"
  | "workspaceGuide"
  | "workspaceSkills"
  | "task"
  | "checkpoint"
  | "previousGoal"
  | "previousResult"
  | "omitted"
  | "seed"
  | "memory"
  | "memoryIndex"
  | "unavailable"
  | "skills"
  | "tasks"
  | "reports"
  | "commitments"
  | "schedules"
  | "intentions"
  | "actions"
  | "extra"
  | "instructions"
  | "quote"
  | "files"
  | "input"
  | "history";

export type ContextSection = {
  id: ContextSectionId;
  title: string;
  value: unknown;
  /** Final rendered text after budget allocation and truncation. */
  text: string;
  rendered: boolean;
  tokens: number;
  bytes: number;
  /** Token budget allocated to this section. */
  budget: number | null;
  /** Byte limit before truncation (bytes). */
  limit: number;
  weight: number;
  required: boolean;
};

export type ContextBudget = {
  windowTokens: number;
  windowBytes: number;
  defaultLimit: number;
  historyTokens: number;
};

export function contextBudget(window = Infinity): ContextBudget {
  return {
    windowTokens: window,
    windowBytes: Number.isFinite(window)
      ? Math.max(
          0,
          Math.floor(
            window * bytesPerToken * contextLimits.turnWindowShare,
          ),
        )
      : Infinity,
    defaultLimit: contextLimits.instructionBytes,
    historyTokens: Number.isFinite(window)
      ? Math.min(window, contextLimits.historyWindowTokens)
      : contextLimits.historyWindowTokens,
  };
}

/** Byte limit applied to each optional section before weighted sharing. */
export function instructionLimit(window = Infinity) {
  return contextBudget(window).defaultLimit;
}

export function contextOrigin(source?: string) {
  switch (source) {
    case "automation":
      return "Automation event";
    case "delegate":
      return "Chat handoff";
    case "worker":
      return "Background task";
    default:
      return "User";
  }
}

export const sectionTitles: Record<ContextSectionId, string> = {
  system: "System",
  userInstructions: "User instructions",
  now: "Current time",
  workspace: "Current workspace",
  workspaceGuide: "Workspace guide",
  workspaceSkills: "Available skills (read SKILL.md directly by path when relevant)",
  task: "Task",
  checkpoint: "Recent progress",
  previousGoal: "Previous task (background only; handle only the new request)",
  previousResult: "Last result (check completed actions first, then continue)",
  omitted: "History range",
  seed: "Conversation seed",
  memory: "Confirmed memories",
  memoryIndex: "Other memory index",
  unavailable: "Unavailable memories",
  skills: "Enabled skills",
  tasks: "Task progress",
  reports: "Task reports",
  commitments: "Open commitments",
  schedules: "Upcoming schedules",
  intentions: "Pending follow-ups",
  actions: "Recent action receipts",
  extra: "Matching rule additions",
  instructions: "Rule-specified work",
  quote: "Quoted message",
  files: "Attachments",
  input: "Current request",
  history: "Conversation history",
};

export const sectionWeights: Partial<Record<ContextSectionId, number>> = {
  userInstructions: 4,
  workspace: 2,
  workspaceGuide: 4,
  workspaceSkills: 2,
  checkpoint: 2,
  previousGoal: 2,
  previousResult: 2,
  seed: 2,
  memory: 2,
  tasks: 2,
  reports: 2,
  extra: 2,
  instructions: 4,
  quote: 2,
};

const sectionSeparatorBytes = 2;

const notes: Partial<Record<ContextSectionId, string>> = {
  userInstructions: "User instructions truncated",
  workspaceGuide: "Workspace instructions truncated",
};

const requiredSections: Partial<Record<ContextSectionId, true>> = {
  now: true,
  task: true,
  input: true,
};

function truncateSection(
  section: ContextSection,
  limit: number,
  note: string,
) {
  const bytes = Buffer.from(section.text);
  if (bytes.length <= limit) return section.text;
  const suffix = `\n[${note}]`;
  const suffixBytes = Buffer.byteLength(suffix);
  const room = limit - suffixBytes;
  if (room <= 0) return "";
  // For JSON array sections, drop trailing items cleanly to preserve valid JSON.
  if (Array.isArray(section.value) && section.value.length > 0) {
    const header = `【${section.title}】\n`;
    const kept: unknown[] = [];
    let current = header + "[]";
    for (const item of section.value) {
      const candidate = header + JSON.stringify([...kept, item]);
      if (Buffer.byteLength(candidate) > room) break;
      kept.push(item);
      current = candidate;
    }
    if (kept.length > 0) return current + suffix;
  }
  const prefix = new TextDecoder().decode(bytes.subarray(0, room), {
    stream: true,
  });
  return prefix.replace(/\s+$/u, "") + suffix;
}

function allocateSections(
  sections: ContextSection[],
  pool: number,
): Map<ContextSection, number> {
  const limits = new Map<ContextSection, number>();
  if (!Number.isFinite(pool)) {
    for (const section of sections)
      limits.set(section, Math.min(section.bytes, section.limit));
    return limits;
  }
  let remaining = Math.max(0, pool);
  let active = sections
    .filter((section) => section.bytes > 0)
    .map((section) => ({
      section,
      want: Math.min(section.bytes, section.limit),
    }));
  while (active.length && remaining > 0) {
    const totalWeight = active.reduce(
      (sum, item) => sum + item.section.weight,
      0,
    );
    if (!totalWeight) break;
    let used = 0;
    const next: typeof active = [];
    for (const item of active) {
      const share = (remaining * item.section.weight) / totalWeight;
      const give = Math.min(item.want, share);
      limits.set(item.section, (limits.get(item.section) ?? 0) + give);
      item.want -= give;
      used += give;
      if (item.want > 0.5) next.push(item);
    }
    if (used <= 0) break;
    remaining -= used;
    active = next;
  }
  for (const [section, value] of limits)
    limits.set(section, Math.floor(value));
  return limits;
}

function sectionBody(title: string, text: string) {
  return `【${title}】\n${text}`;
}

export function historyTokens(rows: unknown[] = []) {
  return rows.reduce<number>(
    (total, row) => total + textTokens(JSON.stringify(row)),
    0,
  );
}

/**
 * Build the canonical budgeted section list for one turn. Optional sections
 * share the turn budget by weight; required sections stay intact.
 */
export function contextSections(
  context: TurnContext,
  input: string,
  options: { window?: number; systemPrompt?: string } = {},
): ContextSection[] {
  const budget = contextBudget(options.window ?? Infinity);
  const sections: ContextSection[] = [];
  const add = (id: ContextSectionId, value: unknown) => {
    const notice =
      context.sectionNotice?.[
        id as keyof NonNullable<TurnContext["sectionNotice"]>
      ];
    const effective = notice ?? value;
    if (
      effective == null ||
      effective === "" ||
      (Array.isArray(effective) && !effective.length)
    )
      return;
    const isReplaced =
      !notice &&
      !!context.replaced?.[id as keyof NonNullable<TurnContext["replaced"]>];
    const title = isReplaced
      ? `${sectionTitles[id]} (updated)`
      : sectionTitles[id];
    const body = sectionBody(
      title,
      typeof effective === "string" ? effective : JSON.stringify(effective),
    );
    const required = !!requiredSections[id];
    const limit = required ? Infinity : budget.defaultLimit;
    const bytes = Buffer.byteLength(body) + sectionSeparatorBytes;
    sections.push({
      id,
      title,
      value: effective,
      text: body,
      rendered: true,
      tokens: 0,
      bytes,
      budget: null,
      limit: limit + sectionSeparatorBytes,
      weight: sectionWeights[id] ?? 1,
      required,
    });
  };
  if (options.systemPrompt)
    sections.push({
      id: "system",
      title: sectionTitles.system,
      value: options.systemPrompt,
      text: options.systemPrompt,
      rendered: false,
      tokens: textTokens(options.systemPrompt),
      bytes: Buffer.byteLength(options.systemPrompt),
      budget: null,
      limit: Infinity,
      weight: 1,
      required: false,
    });
  add("userInstructions", context.userInstructions);
  if (context.now)
    add("now", formatCurrentTime(context.now, context.timezone) ?? context.now);
  const workspace =
    context.workspace && !context.omitWorkspaceMeta
      ? {
          title: context.workspace.title,
          directory: context.workspace.directory,
          ...(context.workspace.projectId
            ? { projectId: context.workspace.projectId }
            : {}),
        }
      : undefined;
  add("workspace", workspace);
  add("workspaceGuide", context.workspace?.guide);
  add("workspaceSkills", context.workspace?.skills);
  add("task", context.title);
  add("checkpoint", context.checkpoint);
  add("previousGoal", context.previousGoal);
  add("previousResult", context.previousResult);
  if (context.omitted)
    add(
      "omitted",
      "Some earlier records are outside this turn; search originals when needed.",
    );
  add("seed", context.seed);
  add("memory", context.memory);
  add("memoryIndex", context.memoryIndex);
  add("unavailable", context.unavailable);
  add("skills", context.skills);
  add("tasks", context.tasks);
  add("reports", context.reports);
  add("commitments", context.commitments);
  add("schedules", context.schedules);
  add("intentions", context.intentions);
  add("actions", context.actions);
  add("extra", context.extra);
  add("instructions", context.instructions);
  add("quote", context.quote);
  add("files", context.files);
  if (input !== "")
    sections.push({
      id: "input",
      title: `Current request · ${contextOrigin(context.source)}`,
      value: input,
      text: sectionBody(`Current request · ${contextOrigin(context.source)}`, input),
      rendered: true,
      tokens: 0,
      bytes:
        Buffer.byteLength(
          sectionBody(`Current request · ${contextOrigin(context.source)}`, input),
        ) + sectionSeparatorBytes,
      budget: null,
      limit: Infinity,
      weight: 1,
      required: true,
    });

  const rendered = sections.filter((section) => section.rendered);
  const required = rendered.filter((section) => section.required);
  const optional = rendered.filter((section) => !section.required);
  const reserved = required.reduce((sum, section) => sum + section.bytes, 0);
  const limits = allocateSections(
    optional,
    Number.isFinite(budget.windowBytes)
      ? Math.max(0, budget.windowBytes - reserved)
      : Infinity,
  );
  for (const section of rendered) {
    if (section.required) {
      section.tokens = textTokens(section.text);
      section.budget = section.tokens;
      continue;
    }
    const limit = limits.get(section) ?? 0;
    if (limit <= 0) {
      section.text = "";
      section.tokens = 0;
      section.budget = 0;
      continue;
    }
    if (section.bytes > limit)
      section.text = truncateSection(
        section,
        Math.max(0, limit - sectionSeparatorBytes),
        notes[section.id] ?? `${section.title} truncated`,
      );
    section.tokens = textTokens(section.text);
    section.budget = Math.floor(
      Math.max(0, limit - sectionSeparatorBytes) / bytesPerToken,
    );
  }
  if (context.history?.length)
    sections.push({
      id: "history",
      title: sectionTitles.history,
      value: context.history,
      text: "",
      rendered: false,
      tokens: historyTokens(context.history),
      bytes: Buffer.byteLength(JSON.stringify(context.history)),
      budget: budget.historyTokens,
      limit: Infinity,
      weight: 1,
      required: false,
    });
  return sections;
}

/** Canonical rendered prompt for a turn; runtimes should delegate renderTurn here. */
export function renderContext(
  context: TurnContext,
  input: string,
  window = Infinity,
) {
  return contextSections(context, input, { window })
    .filter((section) => section.rendered && section.text)
    .map((section) => section.text)
    .join("\n\n");
}

/**
 * Reconstruct the storage-side history sections used by contextUsage when no
 * assembled TurnContext is available. Uses the same titles and token counting.
 */
export function storedContextSections(input: {
  seed?: string;
  history?: unknown[];
  budget?: ContextBudget;
}): ContextSection[] {
  const budget = input.budget ?? contextBudget();
  const sections: ContextSection[] = [];
  const add = (id: ContextSectionId, value: unknown) => {
    if (value == null || value === "" || (Array.isArray(value) && !value.length))
      return;
    const title = sectionTitles[id];
    const text = sectionBody(
      title,
      typeof value === "string" ? value : JSON.stringify(value),
    );
    sections.push({
      id,
      title,
      value,
      text,
      rendered: true,
      tokens: textTokens(text),
      bytes: Buffer.byteLength(text),
      budget: Math.floor(budget.defaultLimit / bytesPerToken),
      limit: budget.defaultLimit,
      weight: sectionWeights[id] ?? 1,
      required: false,
    });
  };
  add("seed", input.seed);
  if (input.history?.length)
    sections.push({
      id: "history",
      title: sectionTitles.history,
      value: input.history,
      text: "",
      rendered: false,
      tokens: historyTokens(input.history),
      bytes: Buffer.byteLength(JSON.stringify(input.history)),
      budget: budget.historyTokens,
      limit: Infinity,
      weight: 1,
      required: false,
    });
  return sections;
}
