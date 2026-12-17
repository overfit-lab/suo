export { slash } from "./slash.ts";
import {
  intend,
  quietPattern,
  cancelIntention,
  blackboard,
} from "../autonomy/index.ts";
import { quotaFields, type QuotaKey } from "../contracts/policies.ts";
import { validateQuota } from "./budget.ts";
import { replay } from "../events/index.ts";
import {
  createProject,
  directoryTarget,
  bindProject,
} from "../permissions/projects.ts";
import { ensure, Problem, uid } from "../storage/index.ts";
import {
  tick,
  ruleSchema,
  validateTree,
  type Node,
} from "../behavior/index.ts";
import { IANAZone } from "luxon";
import type { Suo } from "./index.ts";
export async function action(
  core: Suo,
  chat: string,
  op: string,
  args: any,
): Promise<any> {
  const { s, chats } = core;
  const c = s.need(chat, "chat");
  const id = args.id;
  const rev = args.expectedRevision;
  const need = (kind: string) => {
    const r = s.need(id, kind);
    ensure(!rev || rev === r.revision, "数据已变更", 409);
    return r;
  };
  switch (op) {
    case "rule.replay":
      return replay(s, chat, args.spec);
    case "intention.add":
      return intend(s, chat, args);
    case "intention.cancel":
      return cancelIntention(s, chat, id, rev);
    case "task.add":
      if (args.backend) backend(core, args.backend);
      return core.task(chat, args.title, args);
    case "task.control":
      if (args.backend) backend(core, args.backend);
      return core.controlTask(id, args.operation, args);
    case "remind":
      if (args.meeting)
        return core.meeting(
          chat,
          args.title,
          args.at,
          Number(args.duration),
          args.zone,
        );
      return core.schedule(chat, args.title, args.at, args.repeat, args.zone);
    case "schedule.cancel":
      return s.patch(need("schedule").id, { status: "cancelled" });
    case "inbox.read":
      return s.patch(need("inbox").id, { read: true });
    case "inbox.all":
      return s.tx(() =>
        s
          .all("inbox")
          .filter((row) => !row.read)
          .map((row) => s.patch(row.id, { read: true })),
      );
    case "memory.add":
      return core.memory.add(chat, args);
    case "memory.confirm":
    case "memory.archive":
    case "memory.restore":
    case "memory.forget":
    case "memory.update":
    case "memory.move":
      return core.memory.change(chat, op.slice(7), args);
    case "project.add":
      return s.tx(() => createProject(s, chat, args.title));
    case "chat.reference": {
      const message = s.msg(args.messageId);
      const target = s.need(id, "chat");
      ensure(
        !target.archived &&
          id !== chat &&
          message.chat === chat &&
          !message.meta.suppressed &&
          message.status === "done",
        "请确认来源和目标聊天",
      );
      return s.add(id, "system", "引用 · " + c.title, {
        reference: message.id,
        from: chat,
      });
    }
    case "project.unbind": {
      const project = need("project");
      return s.tx(() => {
        if (project.place && s.get(project.place))
          s.patch(project.place, {
            archived: true,
            detached: true,
            projectId: null,
          });
        return s.patch(id, {
          watch: false,
          directory: null,
          identity: null,
          binding: null,
          place: null,
        });
      });
    }
    case "project.bind": {
      const project = need("project");
      ensure(args.confirmed, "需要确认本地目录授权");
      return bindProject(
        s,
        chat,
        project,
        directoryTarget(s, args.directory),
        !!args.watch,
      );
    }
    case "commitment.close":
      return s.patch(need("commitment").id, {
        status: "completed",
        proof: "用户确认完成",
      });
    case "topic.move": {
      chats.link(chat, args.messageId, id);
      return { ok: true };
    }
    case "topic.new": {
      ensure(args.title?.trim(), "请输入话题名称");
      const t = chats.topic(chat, args.title);
      chats.change(chat, { focus: t.id, fixed: true });
      return t;
    }
    case "topic.merge": {
      const from = need("topic");
      const into = s.need(args.into, "topic");
      ensure(
        from.chat === chat && into.chat === chat && id !== into.id,
        "话题无效",
      );
      return s.tx(() => {
        for (const msg of s.messages(chat, Number.MAX_SAFE_INTEGER, 100000, id))
          chats.link(chat, msg.id, into.id);
        const unresolved = s.need(id);
        const latest = s.need(into.id);
        s.patch(into.id, {
          decisions: [
            ...(latest.decisions || []),
            ...(unresolved.decisions || []),
          ],
          checkpoint: [latest.checkpoint, unresolved.checkpoint]
            .filter(Boolean)
            .join("\n"),
        });
        if (c.focus === id) chats.change(chat, { focus: into.id });
        s.del(id);
        return { ok: true };
      });
    }
    case "skill.add":
      return core.skills.learn(chat, args.skill, id, "owner");
    case "skill.test":
      return core.skills.test(need("skill").id);
    case "skill.verify": {
      const r = need("skill");
      const receipt = uid("skillRun");
      const result = await core.skills.execute(
        id,
        args.input,
        undefined,
        false,
        true,
        receipt,
      );
      ensure(result.status === "ok", "未通过验证");
      return { result, hash: r.hash, run: receipt };
    }
    case "skill.confirm": {
      const r = need("skill");
      const proof = s.need(args.run, "skillRun");
      ensure(
        proof.skill === id &&
          proof.hash === r.hash &&
          proof.trial &&
          !proof.counted &&
          proof.status === "completed",
        "试运行结果失效",
      );
      return s.tx(() => {
        s.patch(proof.id, { counted: true, passed: !!args.passed });
        return core.skills.verify(id, !!args.passed, proof.id);
      });
    }
    case "skill.trust": {
      const r = need("skill");
      ensure(args.hash === r.hash && args.confirmed, "请核对源码和摘要");
      return s.patch(id, { trust: args.revoke ? null : r.hash });
    }
    case "skill.enable": {
      const r = need("skill");
      ensure(!r.program || r.status === "effective", "请先通过自测和实际核验");
      return s.patch(id, { enabled: true });
    }
    case "skill.disable":
      return s.patch(need("skill").id, { enabled: false });
    case "skill.rollback": {
      const r = need("skill");
      const old = s
        .all("skill")
        .find(
          (item) => item.skillId === r.skillId && item.version === args.version,
        );
      ensure(old?.status === "effective", "缺少已核验的旧版本");
      s.patch(r.id, { enabled: false });
      return s.patch(old.id, { enabled: true });
    }
    case "tree.toggle":
      return core.tree.toggle(id, args.enabled, rev);
    case "rule.save": {
      return core.tree.save(chat, args.title, args.spec, id, rev, true);
    }
    case "rule.delete":
      return core.tree.remove(chat, id, rev, true);
    case "rule.enable":
    case "rule.disable":
      return s.patch(need("rule").id, { enabled: op === "rule.enable" });
    case "rule.preview": {
      const spec = ruleSchema.parse(args.spec);
      const root = spec.root as Node;
      validateTree(root, spec.phase);
      return tick(root, {
        ...blackboard(s, chat, Date.now(), core.active.has(chat)),
        event: { ...args.event, kind: spec.on },
        action: args.action,
      });
    }
    case "rule.test": {
      const r = need("rule");
      return tick(r.spec.root, {
        event: args.event || { kind: r.spec.on, title: r.title },
        action: args.event?.action,
      });
    }
    case "rule.rollback": {
      const r = need("rule");
      const old = s
        .all("ruleVersion")
        .find((v) => v.ruleId === id && v.version === args.version);
      ensure(old, "未找到旧版本");
      return core.tree.save(chat, old.title, old.spec, id, r.revision, true);
    }
    case "mcp.add":
      return core.mcp.add(args.title, args.config);
    case "mcp.test":
      return core.mcp.discover(need("connector").id);
    case "mcp.authorize": {
      const r = need("connector");
      ensure(
        args.allowed.every((t: string) =>
          r.tools.some((tool: any) => tool.name === t),
        ),
        "工具列表已变化",
      );
      return s.patch(id, {
        enabled: args.allowed.length > 0,
        allowed: args.allowed,
      });
    }
    case "mcp.disable": {
      need("connector");
      const row = s.patch(id, { enabled: false, allowed: [] });
      await core.mcp.close(id);
      return row;
    }
    case "config": {
      const values = args.values;
      for (const [key, value] of Object.entries(values)) {
        if (Object.hasOwn(quotaFields, key)) {
          validateQuota(key as QuotaKey, value);
          continue;
        }
        if (key === "quiet")
          ensure(
            typeof value === "string" && (!value || quietPattern.test(value)),
            "请核对免打扰时段",
          );
        if (key === "proactive") {
          ensure(value === "on" || value === "off", "请选择主动跟进方式");
          continue;
        }
        if (key === "search.provider") {
          ensure(
            typeof value === "string" &&
              ["auto", "off", "tavily", "brave", "exa"].includes(value),
            "未知搜索服务",
          );
          continue;
        }
        if (key === "web.fetch" || key === "web.browser") {
          ensure(value === "on" || value === "off", "无效开关");
          continue;
        }
        const route = /^web\.(.+)\.(search|browser)$/.exec(key);
        if (route) {
          ensure(
            core.runtime.installed().includes(route[1]) &&
              typeof value === "string" &&
              ["native", "suo", "off"].includes(value),
            "无效的助手联网设置",
          );
          continue;
        }
        ensure(
          typeof value === "string" &&
            value.length < 160 &&
            [
              "timezone",
              "theme",
              "name",
              "quiet",
              "learning.mode",
              "agent.default",
              "language",
              "persona",
              "style",
            ].includes(key),
          "未知设置",
        );
        if (key === "timezone") ensure(IANAZone.isValidZone(value), "时区无效");
        if (key === "learning.mode")
          ensure(
            ["on", "off", "frozen", "review_first"].includes(value),
            "学习模式无效",
          );
        if (key === "agent.default") backend(core, value);
      }
      return s.patch("preferences", { values: { ...s.prefs(), ...values } });
    }
    case "stop":
      core.active.get(chat)?.abort();
      return { ok: true };
    case "queue": {
      const msg = s.msg(id);
      ensure(msg.status === "queued" && msg.chat === chat, "该输入已开始", 409);
      if (!args.cancel) ensure(args.text?.trim(), "请输入消息");
      return s.updateMessage(
        id,
        args.cancel ? "cancelled" : "queued",
        {},
        args.text,
      );
    }
    default:
      throw new Problem("未知操作");
  }
}
export function backend(core: Suo, b: string) {
  ensure(
    core.runtime.installed().includes(b) ||
      (b.startsWith("pi/") && core.runtime.availableModels().includes(b)),
    "找不到所选助手，请刷新助手列表",
  );
  return b;
}
