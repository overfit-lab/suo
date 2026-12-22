import { executionChat } from "../context/projectScope.ts";
import { projectWorkspace } from "../permissions/projects.ts";
import { recentEvidence } from "./evidence.ts";
import { referencesSkill } from "../behavior/skillReferences.ts";
import { runProgram, type Entry } from "./program.ts";
import type { Life } from "../core/life.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { isDeepStrictEqual } from "node:util";
import { readyProgram, requireSkillGrant, skillSchema } from "./definition.ts";
import { ensure, Store, uid, digest } from "../storage/index.ts";

export class Skills {
  private work: Life;
  store: Store;
  constructor(work: Life) {
    this.work = work;
    this.store = work.s;
  }
  deletionTarget(id: string, revision: number) {
    const skill = this.store.need(id, "skill");
    const versions = this.store
      .all("skill")
      .filter((row) => row.skillId === skill.skillId);
    ensure(
      skill.revision === revision &&
        versions.every((row) => row.version <= skill.version),
      "Skill changed; select the latest version again",
      409,
    );
    const ids = new Set(versions.map((row) => row.id));
    const refIds = new Set([skill.skillId, ...ids]);
    const rule = this.store
      .all("rule")
      .find((row) => referencesSkill(row.spec.root, refIds));
    ensure(
      !rule,
      "Remove the reference to this skill from rule \"" + rule?.title + "\" first",
      409,
    );
    return { skill, ids };
  }
  remove(id: string, revision: number) {
    return this.store.tx(() => {
      const { skill, ids } = this.deletionTarget(id, revision);
      for (const version of ids) this.store.del(version);
      return { id: skill.id, title: skill.title, removed: ids.size };
    });
  }
  mergeDraft(id: string, into: string) {
    return this.store.tx(() => {
      const draft = this.store.need(id, "skill");
      const kept = this.store.need(into, "skill");
      // Only pristine, unreferenced proposals have no independent version or grant history.
      if (
        draft.id === kept.id ||
        draft.skillId === kept.skillId ||
        draft.originChat !== kept.originChat ||
        draft.hash !== kept.hash ||
        draft.version !== 1 ||
        draft.revision !== 1 ||
        draft.enabled ||
        draft.status !== "proposed" ||
        !draft.source ||
        draft.source === "owner" ||
        draft.sharedToolsGrant ||
        this.store
          .all("skill")
          .some((row) => row.skillId === draft.skillId && row.id !== id) ||
        this.store
          .all("rule")
          .some((row) =>
            referencesSkill(row.spec.root, new Set([draft.skillId, id])),
          )
      )
        return false;
      this.store.patch(kept.id, {
        mergedSources: [
          ...(kept.mergedSources ?? []),
          { id, source: draft.source },
        ],
      });
      this.store.del(id);
      return true;
    });
  }
  learn(chat: string, input: unknown, priorId?: string, source?: string) {
    const draft = skillSchema.parse(input);
    const mode = this.store.prefs()["learning.mode"];
    ensure(learningCapabilities(mode).author, "Learning is paused");
    const previous = priorId ? this.store.need(priorId, "skill") : undefined;
    const skillId = previous?.skillId || uid("package");
    const version =
      1 +
      Math.max(
        0,
        ...this.store
          .all("skill")
          .filter((s) => s.skillId === skillId)
          .map((s) => s.version),
      );
    return this.store.put("skill", {
      ...draft,
      skillId,
      version,
      hash: digest(draft),
      source,
      originChat: chat,
      status: "proposed",
      history: [],
      enabled: false,
      kindName: draft.program ? "program" : "instructions",
    });
  }
  async run(
    chat: string,
    id: string,
    entry: Entry,
    value: any,
    signal?: AbortSignal,
  ) {
    const skill = this.store.need(id, "skill");
    ensure(
      digest(skillSchema.parse(skill)) === skill.hash,
      "Program version digest mismatch; execution stopped",
    );
    ensure(skill.kindName === "program", "Select a program skill");
    const conversation = executionChat(this.store, chat);
    const project = conversation.projectId
      ? this.store.get(conversation.projectId)
      : undefined;
    ensure(
      !projectWorkspace(project)?.ssh,
      "Skill programs cannot run in an SSH workspace",
      403,
    );
    const cwd = project?.directory || this.store.home;
    const controller = new AbortController();
    const active = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    const checkExecution = () => {
      const current = this.store.need(id, "skill");
      const caller = this.store.need(chat, "chat");
      requireSkillGrant(current);
      ensure(
        current.hash === skill.hash &&
          !caller.archived &&
          !isReadOnly(caller.permission) &&
          learningCapabilities(this.store.prefs()["learning.mode"]).execute,
        "Confirm that this chat allows running commands",
        403,
      );
    };
    const changed = ({ ref }: { ref: string }) => {
      if (![id, chat, "preferences"].includes(ref)) return;
      try {
        checkExecution();
      } catch (error) {
        controller.abort(error);
      }
    };
    try {
      checkExecution();
      this.store.events.on("event", changed);
      return await runProgram(skill, entry, value, cwd, active);
    } finally {
      this.store.events.off("event", changed);
      controller.abort();
    }
  }
  async test(chat: string, id: string, signal?: AbortSignal) {
    const skill = this.store.need(id, "skill");
    ensure(
      learningCapabilities(this.store.prefs()["learning.mode"]).execute,
      "Learning is disabled",
    );
    ensure(skill.program, "Instruction skills have no program to test");
    requireSkillGrant(skill);
    let ok = false;
    let reason = "";
    try {
      const tested = await this.run(chat, id, "test", {}, signal);
      ensure(
        tested === true || tested?.ok === true,
        "test main() must return true or {ok:true}",
      );
      for (const sample of skill.examples) {
        const got = await this.run(chat, id, "program", sample.input, signal);
        ensure(isDeepStrictEqual(got, sample.expected), "Replay result does not match expected output");
      }
      ok = true;
    } catch (error) {
      reason = (error as Error).message;
    }
    const result = {
      ok,
      reason,
      time: Date.now(),
      samples: skill.examples.length,
    };
    this.store.put("skillTest", { skill: id, chat, ...result });
    return this.store.patch(id, {
      tested: result,
      status: ok ? "effective" : "proposed",
      enabled: ok && skill.enabled,
    });
  }
  private recordCheck(
    chat: string,
    id: string,
    passed: boolean,
    proof: string,
  ) {
    const skill = this.store.need(id, "skill");
    requireSkillGrant(skill);
    ensure(skill.tested?.ok, "Complete the self-test first");
    const { history, demote } = recentEvidence(skill.history, {
      passed,
      proof,
      at: Date.now(),
    });
    if (demote)
      this.store.inbox(
        chat,
        "Skill paused · " + skill.title,
        "Recent verification failed; check the input and program version",
      );
    return this.store.patch(id, {
      history,
      ...(demote
        ? {
            enabled: false,
            status: "proposed",
            tested: null,
            evidence: "proposed",
          }
        : {}),
    });
  }
  async execute(
    chat: string,
    id: string,
    input: any,
    signal?: AbortSignal,
    {
      trial = false,
      receipt = uid("skillRun"),
      runId,
    }: {
      trial?: boolean;
      receipt?: string;
      runId?: string;
    } = {},
  ) {
    const skill = this.store.need(id, "skill");
    ensure(
      learningCapabilities(this.store.prefs()["learning.mode"]).execute &&
        (trial ? skill.tested?.ok : readyProgram(skill)),
      "This version has not passed its test or is disabled",
    );
    const result = await this.run(chat, id, "program", input, signal);
    ensure(
      result &&
        ["ok", "escalate", "needs_input", "failed"].includes(result.status),
      "Skill output does not match the contract",
    );
    const completed = result.status === "ok";
    let checked: boolean | undefined;
    if (skill.check && completed) {
      const verdict = await this.run(
        chat,
        id,
        "check",
        { input, result },
        signal,
      );
      checked = verdict === true || verdict?.ok === true;
    }
    this.store.tx(() => {
      const counted = checked !== undefined && !trial;
      this.store.put(
        "skillRun",
        {
          chat,
          skill: id,
          runId,
          hash: skill.hash,
          inputDigest: digest(input),
          resultDigest: digest(result),
          status: completed && checked !== false ? "completed" : "needs_review",
          checked,
          counted,
          trial,
        },
        receipt,
      );
      if (counted) this.recordCheck(chat, id, checked === true, receipt);
    });
    ensure(checked !== false, "Result check failed");
    return result;
  }
}
