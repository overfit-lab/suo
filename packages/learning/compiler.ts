import { successfulCall, type Evidence } from "../skills/evidence.ts";
import { readyProgram } from "../skills/definition.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { replay } from "../events/index.ts";
import { digest } from "../storage/index.ts";
import { type Outcomes, permitted } from "./review.ts";
import type { Turns } from "./state.ts";

// Use only arguments already published with the reviewed version. Tool calls
// retain digests, never a second copy of the user's data.
function verifiedCall(work: Life, row: Item) {
  const skill = work.s.get(row.skill);
  if (!skill || !readyProgram(skill) || !successfulCall(skill, row)) return;
  const input = [
    {},
    ...skill.examples.map((e: { input: unknown }) => e.input),
  ].find((value) => digest(value) === row.inputDigest);
  if (input === undefined) return;
  return { skill, input };
}

export function distill(
  work: Life,
  report: Item,
  turns: Turns,
  minimum: number,
  result: Outcomes,
  stats: Evidence,
) {
  const { chat } = report;
  const { s } = work;
  const decisions = new Map(
    s.decisions(chat, "message.received", "event").map((d) => [d.eventId, d]),
  );
  const operations = Map.groupBy(
    s.all("operation", chat, 1000),
    (op) => op.runId,
  );
  const projectId = s.need(chat, "chat").projectId;
  const retained: string[] = [];
  const groups = Map.groupBy(turns, (t) => t.input.text);
  for (const [phrase, group] of groups) {
    if (
      !/^[\p{L}\p{N} _\-，。！？、!?]{2,64}$/u.test(phrase) ||
      /[a-zA-Z0-9_-]{20,}|\d{7,}|密码|密钥|验证码|口令|password|token|secret/i.test(
        phrase,
      )
    )
      continue;
    const rows = group.flatMap(({ run, input, answer }) => {
      const decision = decisions.get(input.id);
      if (
        decision?.status !== "completed" ||
        decision.route !== "agent" ||
        decision.ruleIds.length ||
        !decision.facts.event.standalone ||
        answer.meta.runId !== run.id ||
        decision.facts.chat.projectId !== projectId ||
        input.source !== group[0].input.source
      )
        return [];
      const actions = operations.get(run.id);
      if (
        !actions?.length ||
        actions.some(
          (op) =>
            op.status !== "completed" ||
            (!op.readOnly && op.title !== "skill_run"),
        )
      )
        return [];
      const used = stats.byRun.get(run.id);
      return used?.length === 1 ? used : [];
    });
    if (rows.length !== group.length) continue;
    const verified = verifiedCall(work, rows[0]);
    if (
      !verified ||
      rows.some(
        (row) =>
          row.skill !== rows[0].skill ||
          row.inputDigest !== rows[0].inputDigest ||
          !successfulCall(verified.skill, row),
      )
    )
      continue;
    if (group.length < minimum) {
      retained.push(...group.map((t) => t.run.id));
      continue;
    }
    const { skill, input } = verified;
    const key = digest([chat, phrase]);
    const title = `Call "${skill.title}" · ${phrase}`;
    const definition = {
      on: "message.received",
      root: {
        type: "sequence",
        children: [
          { type: "condition", path: "chat.id", op: "eq", value: chat },
          ...(projectId
            ? [
                {
                  type: "condition",
                  path: "chat.projectId",
                  op: "eq",
                  value: projectId,
                },
              ]
            : []),
          { type: "condition", path: "event.text", op: "eq", value: phrase },
          {
            type: "condition",
            path: "event.standalone",
            op: "eq",
            value: true,
          },
          {
            type: "condition",
            path: "event.source",
            op: "eq",
            value: group[0].input.source,
          },
          { type: "skill", skillId: skill.id, version: skill.version, input },
        ],
      },
    };
    const evidence = replay(s, chat, definition);
    if (
      evidence.matched !== rows.length ||
      evidence.unknown ||
      !permitted(work, chat, "tree_evolve", { title, definition })
    )
      continue;
    const rule = work.tree.learn(chat, title, definition, key, report.id);
    if (rule) result.rules.push(rule.id);
  }
  return retained.slice(-decisions.size);
}
