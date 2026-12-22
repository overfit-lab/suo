import {
  boundedInstructions,
  instructionBytes,
} from "../context/instructions.ts";
import { bytesPerToken } from "../context/tokens.ts";
import { type HistoryRow, type TurnContext } from "../context/assembly.ts";
import { formatCurrentTime, formatTime } from "../context/time.ts";

export { buildSystemPrompt, systemPrompt } from "../prompt/index.ts";
export type { AssistantContext } from "../prompt/index.ts";

function origin(source?: string) {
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
export function historyText(row: HistoryRow, timezone?: string) {
  const label =
    row.role === "system"
      ? "Notice, reference only"
      : row.role === "assistant"
        ? ""
        : origin(row.source);
  const header =
    label &&
    [label, formatTime(row.created, timezone)]
      .filter(Boolean)
      .join(" · ");
  const notes = [
    row.files?.length && `Attachments ${row.files.join(", ")}`,
    row.reference && `Quote ${JSON.stringify(row.reference)}`,
  ].filter(Boolean);
  return [header && `【${header}】`, row.text, ...notes]
    .filter(Boolean)
    .join("\n");
}

export function renderTurn(
  context: TurnContext,
  input: string,
  window = Infinity,
) {
  // Allow up to one fifth of the estimated token window for each scope.
  const limit = Math.min(
    instructionBytes,
    Math.floor((window * bytesPerToken) / 5),
  );
  const blocks: string[] = [];
  const add = (title: string, data: unknown) => {
    if (data == null || data === "" || (Array.isArray(data) && !data.length))
      return;
    blocks.push(
      `【${title}】\n${typeof data === "string" ? data : JSON.stringify(data)}`,
    );
  };
  if (context.userInstructions)
    add(
      "User instructions",
      boundedInstructions(
        context.userInstructions,
        limit,
        "User instructions truncated",
      ),
    );
  if (context.now)
    add(
      "Current time",
      formatCurrentTime(context.now, context.timezone) ?? context.now,
    );
  const workspace = context.workspace && {
    title: context.workspace.title,
    directory: context.workspace.directory,
    ...(context.workspace.projectId
      ? { projectId: context.workspace.projectId }
      : {}),
  };
  add("Current workspace", workspace);
  if (context.workspace?.guide)
    add(
      "Workspace guide",
      boundedInstructions(
        context.workspace.guide,
        limit,
        "Workspace instructions truncated",
      ),
    );
  if (context.workspace?.skills)
    add(
      "Available skills (read SKILL.md directly by path when relevant)",
      context.workspace.skills,
    );
  add("Task", context.title);
  add("Recent progress", context.checkpoint);
  add(
    "Previous task (background only; handle only the new request)",
    context.previousGoal,
  );
  add(
    "Last result (check completed actions first, then continue)",
    context.previousResult,
  );
  add("Earlier conversation summary", context.earlier);
  if (context.omitted)
    add(
      "History range",
      "Some earlier records are outside this turn; search originals when needed.",
    );
  add("Branch source", context.snapshot);
  add("Earlier conversation excerpt", context.compact);
  add("Confirmed memories", context.memory);
  add("Other memory index", context.memoryIndex);
  add("Unavailable memories", context.unavailable);
  add("Enabled skills", context.skills);
  add("Task progress", context.tasks);
  add("Task reports", context.reports);
  add("Open commitments", context.commitments);
  add("Upcoming schedules", context.schedules);
  add("Pending follow-ups", context.intentions);
  add("Recent action receipts", context.actions);
  add("Matching rule additions", context.extra);
  add("Rule-specified work", context.instructions);
  add("Quoted message", context.quote);
  add("Attachments", context.files);
  add(`Current request · ${origin(context.source)}`, input);
  return blocks.join("\n\n");
}
export function externalTurn(context: TurnContext, input: string) {
  const history = context.history?.map((row) => ({
    speaker:
      row.role === "assistant"
        ? "Assistant"
        : row.role === "system"
          ? "Notice"
          : origin(row.source),
    text: historyText(row, context.timezone),
  }));
  return [
    history?.length &&
      `【Earlier conversation, reference only】\n${JSON.stringify(history)}`,
    renderTurn(context, input),
  ]
    .filter(Boolean)
    .join("\n\n");
}
