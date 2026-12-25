import { referencesSkill } from "../behavior/skillReferences.ts";
import { setRuleState } from "../behavior/versions.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, Problem, digest, uid } from "../storage/index.ts";
import {
  activeVersion,
  createVersion,
  currentVersion,
  mirrorVersion,
  parseSkillDraft,
  readyProgram,
  skillContent,
  skillKind,
  skillTitleKey,
  versionHash,
  type SkillVersion,
} from "./definition.ts";
import { nextSkillStatus, recentEvidence } from "./evidence.ts";
import { selfTest, runVersion } from "./execution.ts";
import type { Entry } from "./program.ts";
import type { Life } from "../core/life.ts";

export class Skills {
  private work: Life;
  private store;
  constructor(work: Life) {
    this.work = work;
    this.store = work.s;
  }

  private recordTest(
    skillId: string,
    version: SkillVersion,
    conversationId: string,
  ) {
    if (!version.tested) return;
    this.store.put("skillTest", {
      skill: skillId,
      version: version.version,
      hash: version.hash,
      conversationId,
      ...version.tested,
    });
  }

  async learn(
    conversationId: string,
    input: unknown,
    existingId?: string,
    source?: string,
    signal?: AbortSignal,
  ) {
    const commit = await this.prepare(
      conversationId,
      input,
      existingId,
      source,
      signal,
    );
    return commit();
  }

  async prepare(
    conversationId: string,
    input: unknown,
    existingId?: string,
    source?: string,
    signal?: AbortSignal,
  ) {
    const draft = parseSkillDraft(input);
    const capabilities = learningCapabilities(
      this.store.prefs()["learning.mode"],
    );
    ensure(capabilities.author, "Learning is paused");
    const initial = this.store.all("skill");
    let existing = existingId
      ? this.store.need(existingId, "skill")
      : undefined;
    const title = skillTitleKey(draft.title);
    const byTitle = initial.find((row) => skillTitleKey(row.title) === title);
    if (!existing && byTitle) existing = byTitle;
    if (existing)
      ensure(
        !byTitle || byTitle.id === existing.id,
        "A skill with this name already exists",
        409,
      );
    const nextBefore =
      Math.max(
        0,
        ...((existing?.versions ?? []) as SkillVersion[]).map(
          (row) => row.version,
        ),
      ) + 1;
    const tested =
      skillKind(draft) === "program"
        ? await selfTest(this.work, conversationId, draft, signal)
        : undefined;
    signal?.throwIfAborted();
    if (tested && !tested.ok) {
      if (existing)
        this.store.put("skillTest", {
          skill: existing.id,
          version: nextBefore,
          hash: versionHash(draft),
          conversationId,
          ...tested,
        });
      throw new Problem(
        `自测未通过：${tested.reason || "请检查测试用例"}`,
        400,
      );
    }
    return () =>
      this.store.tx(() => {
        signal?.throwIfAborted();
        const policy = learningCapabilities(
          this.store.prefs()["learning.mode"],
        );
        ensure(policy.author, "Learning is paused");
        const admitted = policy.admitSkills;
        const current = existing && this.store.need(existing.id, "skill");
        ensure(
          current?.revision === existing?.revision &&
            !this.store
              .all("skill")
              .some(
                (row) =>
                  row.id !== current?.id && skillTitleKey(row.title) === title,
              ),
          "技能已更新，请重新检查",
          409,
        );
        if (current) {
          const versions: SkillVersion[] = [...(current.versions ?? [])];
          const next = Math.max(0, ...versions.map((row) => row.version)) + 1;
          const version = createVersion(
            draft,
            conversationId,
            source,
            next,
            admitted ? "provisional" : "proposed",
            tested,
          );
          versions.push(version);
          const changes: Record<string, unknown> = {
            versions,
            version: next,
            ...(admitted
              ? mirrorVersion(version, { ...current, versions })
              : current.activeVersion == null
                ? {
                    ...mirrorVersion(version, { ...current, versions }),
                    activeVersion: null,
                    pendingVersion: next,
                    enabled: false,
                    status: "proposed",
                  }
                : { pendingVersion: next }),
          };
          if (admitted) {
            changes.pendingVersion = null;
            changes.enabled = true;
            changes.originConversationId =
              current.originConversationId ?? conversationId;
            changes.source = source;
          }
          const updated = this.store.patch(current.id, changes);
          this.recordTest(updated.id, version, conversationId);
          return updated;
        }
        const version = createVersion(
          draft,
          conversationId,
          source,
          1,
          admitted ? "provisional" : "proposed",
          tested,
        );
        const created = this.store.put("skill", {
          ...skillContent(draft),
          hash: version.hash,
          tested: version.tested,
          version: 1,
          versions: [version],
          activeVersion: admitted ? 1 : null,
          pendingVersion: admitted ? null : 1,
          enabled: admitted,
          status: version.status,
          history: [],
          ...(source ? { source } : {}),
          originConversationId: conversationId,
        });
        this.recordTest(created.id, version, conversationId);
        return created;
      });
  }

  async approve(conversationId: string, id: string, signal?: AbortSignal) {
    const skill = this.store.need(id, "skill");
    const pending =
      skill.pendingVersion == null
        ? undefined
        : (skill.versions ?? []).find(
            (row: SkillVersion) => row.version === skill.pendingVersion,
          );
    const active = activeVersion(skill);
    const target: SkillVersion | undefined =
      pending ?? (skill.status === "proposed" ? active : undefined);
    ensure(target, "This skill is not waiting for approval", 409);
    const revision = skill.revision;
    let tested = target.tested;
    if (target.kindName === "program") {
      tested = await selfTest(
        this.work,
        conversationId,
        parseSkillDraft({
          title: target.title,
          description: target.description,
          program: target.program,
          test: target.test,
          check: target.check,
          examples: target.examples ?? [],
        }),
        signal,
      );
      if (!tested.ok) {
        const failedVersion = { ...target, tested };
        this.store.patch(
          id,
          {
            versions: (skill.versions ?? []).map((row: SkillVersion) =>
              row.version === target.version ? failedVersion : row,
            ),
            ...(skill.activeVersion == null ? { tested } : {}),
          },
          revision,
        );
        this.recordTest(id, failedVersion, conversationId);
        throw new Problem(
          `自测未通过：${tested.reason || "请检查测试用例"}`,
          400,
        );
      }
    }
    return this.store.tx(() => {
      const latest = this.store.need(id, "skill");
      ensure(
        latest.revision === revision,
        "Skill changed while testing; retry approval",
        409,
      );
      const versions: SkillVersion[] = (latest.versions ?? []).map(
        (row: SkillVersion) =>
          row.version === target.version
            ? { ...row, status: "provisional", tested }
            : row,
      );
      const approved = versions.find((row) => row.version === target.version)!;
      const updated = this.store.patch(id, {
        ...mirrorVersion(approved, latest),
        versions,
        pendingVersion: null,
        enabled: true,
      });
      this.recordTest(id, approved, conversationId);
      return updated;
    });
  }

  async run(
    conversationId: string,
    id: string,
    entry: Entry,
    value: unknown,
    signal?: AbortSignal,
  ) {
    const skill = this.store.need(id, "skill");
    const version = currentVersion(skill);
    ensure(version, "Skill has no version to run");
    return runVersion(
      this.work,
      conversationId,
      skill,
      version,
      entry,
      value,
      signal,
    );
  }

  private recordOutcome(
    skillId: string,
    versionNumber: number,
    passed: boolean,
    proof: string,
  ) {
    const skill = this.store.need(skillId, "skill");
    const versions: SkillVersion[] = (skill.versions ?? []).map(
      (row: SkillVersion) => ({ ...row }),
    );
    const version = versions.find((row) => row.version === versionNumber);
    if (!version) return;
    const { history } = recentEvidence(version.history ?? [], {
      passed,
      proof,
      at: Date.now(),
    });
    version.history = history;
    if (version.status === "provisional")
      version.status = nextSkillStatus(version.status, history);
    const active = skill.activeVersion === versionNumber;
    this.store.patch(skillId, {
      versions,
      ...(active
        ? {
            status: version.status,
            history,
            tested: version.tested,
            ...(version.status === "proposed" ? { enabled: false } : {}),
          }
        : {}),
    });
  }

  async execute(
    conversationId: string,
    id: string,
    input: unknown,
    signal?: AbortSignal,
    {
      trial = false,
      receipt = uid("skillRun"),
      runId,
    }: { trial?: boolean; receipt?: string; runId?: string } = {},
  ) {
    const skill = this.store.need(id, "skill");
    const version = trial ? currentVersion(skill) : activeVersion(skill);
    ensure(version, "This skill has no active version");
    ensure(
      version.kindName === "program" && version.program,
      "Select a program skill",
    );
    ensure(
      learningCapabilities(this.store.prefs()["learning.mode"]).execute &&
        (trial ? !!version.tested?.ok : readyProgram(skill)),
      "This skill has not passed its test or is disabled",
    );
    const attemptOptions = {
      trial,
      receipt,
      runId,
      inputDigest: digest(input),
    };
    const counted = !trial;
    const runOrRecord = async (entry: "program" | "check", payload: unknown) => {
      try {
        return await runVersion(
          this.work,
          conversationId,
          skill,
          version,
          entry,
          payload,
          signal,
          attemptOptions,
        );
      } catch (error) {
        if (counted && !signal?.aborted) {
          this.store.tx(() =>
            this.recordOutcome(id, version.version, false, receipt),
          );
        }
        throw error;
      }
    };
    const result = await runOrRecord("program", input);
    ensure(
      result &&
        ["ok", "escalate", "needs_input", "failed"].includes(result.status),
      "Skill output does not match the contract",
    );
    const completed = result.status === "ok";
    let checked: boolean | undefined;
    if (version.check && completed) {
      const verdict = await runOrRecord("check", { input, result });
      checked = verdict === true || verdict?.ok === true;
    }
    const passed = completed && checked !== false;
    this.store.tx(() => {
      this.store.put(
        "skillRun",
        {
          conversationId,
          skill: skill.id,
          version: version.version,
          runId,
          hash: version.hash,
          inputDigest: digest(input),
          resultDigest: digest(result),
          status: completed && checked !== false ? "completed" : "needs_review",
          checked,
          counted,
          trial,
        },
        receipt,
      );
      if (counted) this.recordOutcome(id, version.version, passed, receipt);
    });
    ensure(checked !== false, "Result check failed");
    return result;
  }

  rollback(id: string, versionNumber?: number) {
    return this.store.tx(() => {
      const skill = this.store.need(id, "skill");
      const versions: SkillVersion[] = skill.versions ?? [];
      const target =
        versionNumber != null && versionNumber > 0
          ? versions.find((row) => row.version === versionNumber)
          : [...versions]
              .filter(
                (row) =>
                  row.version !== skill.activeVersion &&
                  row.status !== "proposed",
              )
              .sort((left, right) => right.version - left.version)[0];
      ensure(
        target && target.status !== "proposed",
        "Select an approved previous version",
      );
      const restored = { ...target, status: target.status };
      const updated = this.store.patch(id, {
        ...mirrorVersion(restored, skill),
        versions: versions.map((row) =>
          row.version === restored.version ? restored : row,
        ),
        pendingVersion: null,
        enabled: true,
      });
      return updated;
    });
  }

  remove(id: string, revision?: number) {
    return this.store.tx(() => {
      const skill = this.store.need(id, "skill");
      ensure(
        revision === undefined || revision === skill.revision,
        "Item updated; refresh and try again",
        409,
      );
      for (const rule of this.store.all("rule")) {
        if (
          rule.enabled &&
          referencesSkill(rule.spec.root, new Set([skill.id]))
        )
          setRuleState(this.store, rule, false, {
            disabledReason: `技能「${skill.title}」已删除`,
          });
      }
      this.store.del(id);
      return { id: skill.id, title: skill.title, removed: 1 };
    });
  }

  mergeDuplicate(id: string) {
    return this.store.tx(() => {
      const skill = this.store.need(id, "skill");
      const earlier = this.store
        .all("skill")
        .filter(
          (row) =>
            row.id !== id &&
            row.kindName === skill.kindName &&
            (skill.kindName === "program"
              ? row.program === skill.program
              : row.hash === skill.hash) &&
            row.created <= skill.created,
        )
        .sort((left, right) => left.created - right.created)[0];
      if (!earlier) return false;
      for (const rule of this.store.all("rule")) {
        if (rule.enabled && referencesSkill(rule.spec.root, new Set([id])))
          setRuleState(this.store, rule, false, {
            disabledReason: "技能与已有技能重复",
          });
      }
      this.store.del(id);
      return true;
    });
  }
}
