import { recentEvidence } from "./evidence.ts";
import { referencesSkill } from "../behavior/skillReferences.ts";
import { compileSkill, type Entry } from "./modules.ts";
import { runProgram } from "./program.ts";
import type { Life } from "../core/life.ts";
import { registry } from "../tools/index.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ensure, Store, uid, digest } from "../storage/index.ts";
import { AsyncLocalStorage } from "node:async_hooks";

export const skillSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(16384),
  program: z.string().max(120000).optional(),
  test: z.string().max(64000).optional(),
  check: z.string().max(32000).optional(),
  examples: z
    .array(z.object({ input: z.any(), expected: z.any() }))
    .max(30)
    .default([]),
});
export function requireSkillGrant(skill: import("../contracts/index.ts").Item) {
  if (skill.kindName === "program")
    ensure(
      skill.hash && skill.sharedToolsGrant === skill.hash,
      "请先在技能详情中授权运行此版本",
      403,
    );
}

export class Skills {
  private calls = new AsyncLocalStorage<string[]>();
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
      "技能已变更，请重新选择最新版本",
      409,
    );
    const ids = new Set(versions.map((row) => row.id));
    const rule = this.store
      .all("rule")
      .find((row) => referencesSkill(row.spec.root, ids));
    ensure(
      !rule,
      "请先移除行为树规则「" + rule?.title + "」对该技能的引用",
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
  learn(chat: string, input: unknown, priorId?: string, source?: string) {
    const draft = skillSchema.parse(input);
    const mode = this.store.prefs()["learning.mode"];
    ensure(learningCapabilities(mode).author, "学习已暂停");
    compileSkill(draft);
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
      "程序版本摘要不匹配，停止执行",
    );
    const chain = this.calls.getStore() ?? [];
    ensure(!chain.includes(id), "技能调用出现循环");
    ensure(skill.kindName === "program", "请选择程序技能");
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
        "请确认当前聊天允许执行命令",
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
      const tools = registry(this.work, chat, uid("skill"), active, {
        skillExecution: id,
      });
      return await this.calls.run([...chain, id], () =>
        runProgram(skill, entry, value, tools, active),
      );
    } finally {
      this.store.events.off("event", changed);
      controller.abort();
    }
  }
  async test(chat: string, id: string, signal?: AbortSignal) {
    const skill = this.store.need(id, "skill");
    ensure(
      learningCapabilities(this.store.prefs()["learning.mode"]).execute,
      "学习已关闭",
    );
    ensure(skill.program, "说明型技能没有程序可测试");
    requireSkillGrant(skill);
    let ok = false;
    let reason = "";
    try {
      const tested = await this.run(chat, id, "test", {}, signal);
      ensure(
        tested === true || tested?.ok === true,
        "测试 main() 需返回 true 或 {ok:true}",
      );
      for (const sample of skill.examples) {
        const got = await this.run(chat, id, "program", sample.input, signal);
        ensure(isDeepStrictEqual(got, sample.expected), "回放结果与预期不符");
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
  private recordCheck(chat: string, id: string, passed: boolean, proof: string) {
    const skill = this.store.need(id, "skill");
    requireSkillGrant(skill);
    ensure(skill.tested?.ok, "请先完成自测");
    const { history, demote } = recentEvidence(skill.history, {
      passed,
      proof,
      at: Date.now(),
    });
    if (demote)
      this.store.inbox(
        chat,
        "技能暂停 · " + skill.title,
        "近期核验未通过，请检查输入与程序版本",
      );
    return this.store.patch(id, {
      history,
      ...(demote ? {enabled:false, status:"proposed", tested:null} : {}),
    });
  }
  async execute(
    chat: string,
    id: string,
    input: any,
    signal?: AbortSignal,
    { trial = false, receipt = uid("skillRun") } = {},
  ) {
    const skill = this.store.need(id, "skill");
    ensure(
      learningCapabilities(this.store.prefs()["learning.mode"]).execute &&
        skill.tested?.ok &&
        (trial || (skill.status === "effective" && skill.enabled)),
      "该版本尚未通过自测或已经停用",
    );
    const result = await this.run(chat, id, "program", input, signal);
    ensure(
      result &&
        ["ok", "escalate", "needs_input", "failed"].includes(result.status),
      "技能输出不符合契约",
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
    ensure(checked !== false, "结果检查未通过");
    return result;
  }
}
