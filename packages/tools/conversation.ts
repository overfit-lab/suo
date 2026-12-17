import { z } from "zod";
import { eventNames } from "../contracts/policies.ts";
import type { Life } from "../core/life.ts";
import { ensure, uid } from "../storage/index.ts";
import { sanitize } from "../context/index.ts";
import { ruleGuide, tick } from "../behavior/index.ts";
import { skillSchema } from "../skills/index.ts";
import type { Item } from "../contracts/index.ts";
import { type Expose, text, id, obj } from "./index.ts";
import { intend, intentionInput, cancelIntention } from "../autonomy/index.ts";
import { memoryInput, queryInput } from "../memory/index.ts";
export function conversationTools(
  work: Life,
  chat: string,
  runId: string,
  expose: Expose,
  own: (id: string, kind: string) => Item,
  limited: boolean,
) {
  const { s, chats } = work;
  expose(
    "history_search",
    "检索本聊天原文",
    { query: text },
    (a) => s.search(a.query, chat, 10).filter((row) => !row.meta.suppressed),
    { read: true },
  );
  expose(
    "message_get",
    "查看原文",
    { id },
    (a) => {
      const msg = s.msg(a.id);
      ensure(msg.chat === chat && !msg.meta.suppressed, "无权读取");
      return msg;
    },
    { read: true },
  );
  for (const [kind, name] of Object.entries({
    task: "任务",
    topic: "话题",
    commitment: "承诺",
    schedule: "提醒",

    rule: "规则",
    skill: "技能",
  })) {
    expose(
      kind + "_list",
      `当前聊天的${name}列表`,
      {},
      () =>
        (kind === "rule"
          ? work.tree.visibleRules(chat).slice(0, 40)
          : s.all(kind, chat, 40)
        ).map(sanitize),
      { read: true },
    );
    expose(kind + "_get", `查看${name}`, { id }, (a) => own(a.id, kind), {
      read: true,
    });
  }
  expose(
    "memory_search",
    "按关键词检索记忆，默认包含归档。留空可分页查看索引",
    queryInput,
    (a) => work.memory.recall(chat, a),
    { read: true },
  );
  expose(
    "memory_get",
    "按地址、键或编号读取记忆",
    { id: text, includeArchive: z.boolean().default(false) },
    (a) => work.memory.get(chat, a.id, a.includeArchive),
    { read: true },
  );
  expose("notify_owner", "在本地收件区留言", { title: text, body: text }, (a) =>
    s.inbox(chat, a.title, a.body),
  );
  if (limited) return;
  expose(
    "memory_propose",
    "提交记忆供用户确认。chat 当前聊天，project 当前项目，private 个人，scoped 由规则按需引用",
    memoryInput,
    (a) => work.memory.add(chat, a, runId),
  );
  expose(
    "commitment_set",
    "记录未闭环事项",
    { title: text, next: text.optional() },
    (a) => s.put("commitment", { chat, ...a, status: "active" }),
  );
  expose(
    "intention_create",
    "记录一次跟进意图，指定未来时间戳（毫秒）或事件名",
    intentionInput,
    (a) => intend(s, chat, a),
  );
  expose(
    "intention_list",
    "查看跟进意图",
    {},
    () => s.all("intention", chat, 40),
    { read: true },
  );
  expose("intention_cancel", "停止跟进", { id }, (a) =>
    cancelIntention(s, chat, a.id),
  );
  expose("commitment_close", "完成承诺", { id, proof: text }, (a) =>
    s.patch(own(a.id, "commitment").id, {
      proof: a.proof,
      status: "completed",
    }),
  );
  expose(
    "project_list",
    "查看当前工作区",
    {},
    () => {
      const p = s.get(s.need(chat).projectId || "");
      return p ? [{ id: p.id, title: p.title }] : [];
    },
    { read: true },
  );
  expose(
    "project_get",
    "当前项目资料",
    { id },
    (a) => {
      ensure(a.id === s.need(chat).projectId, "无权读取");
      const p = s.need(a.id);
      return { title: p.title, id: p.id, watch: p.watch };
    },
    { read: true },
  );
  expose(
    "source_list",
    "已授权事件来源",
    {},
    () =>
      s
        .all("project")
        .filter((p) => p.watch && p.ownerChat === chat)
        .map((p) => ({
          id: p.id,
          title: p.title,
          kind: "workspace.csv_imported",
        })),
    { read: true },
  );
  expose(
    "source_get",
    "工作区事件字段",
    { id },
    (a) => {
      const row = s.need(a.id, "project");
      ensure(row.watch && row.ownerChat === chat, "无权读取");
      return {
        id: a.id,
        kind: "workspace.csv_imported",
        fields: ["rows", "fileId", "fileName", "fileVersion", "workspaceId"],
      };
    },
    { read: true },
  );
  expose("topic_create", "建立话题", { title: text }, (a) =>
    chats.topic(chat, a.title),
  );
  expose(
    "topic_update",
    "保存决定和断点",
    {
      id,
      checkpoint: text,
      decision: text.optional(),
      expectedRevision: z.number(),
    },
    (a) => {
      const old = own(a.id, "topic");
      return s.patch(
        a.id,
        {
          checkpoint: a.checkpoint,
          source: s.get(runId)?.messageId,
          decisions: [
            ...(old.decisions || []),
            ...(a.decision
              ? [{ text: a.decision, runId, source: s.get(runId)?.messageId }]
              : []),
          ],
        },
        a.expectedRevision,
      );
    },
  );
  expose("topic_link", "关联消息和话题", { messageId: id, topicId: id }, (a) =>
    chats.link(chat, a.messageId, a.topicId),
  );
  expose(
    "schedule_create",
    "创建提醒，when 为 ISO 时间",
    {
      title: text,
      when: text,
      repeat: z.enum(["once", "daily", "weekly", "weekdays"]).optional(),
    },
    (a) => work.schedule(chat, a.title, a.when, a.repeat),
  );
  expose(
    "schedule_update",
    "改提醒时间",
    { id, when: text, title: text },
    (a) =>
      s.tx(() => {
        const old = own(a.id, "schedule");
        s.patch(old.id, { status: "cancelled" });
        return work.schedule(chat, a.title, a.when, old.repeat, old.zone);
      }),
  );
  expose("schedule_cancel", "停止提醒", { id }, (a) =>
    s.patch(own(a.id, "schedule").id, { status: "cancelled" }),
  );
  const related = () =>
    s.all("chat").filter((c) => c.id === chat || c.origin === chat);
  expose(
    "chat_list",
    "列出本人创建或管理的聊天",
    {},
    () => related().map((c) => ({ id: c.id, title: c.title })),
    { read: true },
  );
  expose(
    "chat_get",
    "查看委派状态",
    { id },
    (a) => {
      const c = related().find((c) => c.id === a.id);
      ensure(c, "没有访问权限");
      return sanitize(c);
    },
    { read: true },
  );
  expose(
    "chat_open",
    "创建可见聊天，可指定截止序号开分支",
    {
      title: text,
      relation: z.enum(["new", "sub"]),
      throughSeq: z.number().optional(),
      prompt: text.optional(),
    },
    (a) => {
      ensure(related().length <= 8, "已达委派数量上限");
      const c = chats.new(
        {
          title: a.title,
          relation: a.relation,
          parentId: a.relation === "sub" ? chat : undefined,
          ...(a.throughSeq
            ? {
                sourceConversationId: chat,
                throughSeq: a.throughSeq,
                mode: "fork",
              }
            : {}),
          prompt: a.prompt,
          backend: s.need(chat).backend,
        },
        "agent",
      );
      s.patch(c.id, { origin: chat });
      return { conversationId: c.id };
    },
  );
  for (const name of ["chat_note", "chat_send"])
    expose(name, "向自己创建的聊天发送便笺或请求", { id, text }, (a) => {
      ensure(a.id !== chat && related().some((c) => c.id === a.id), "无权转发");
      return name === "chat_note"
        ? s.add(a.id, "system", a.text, { from: chat })
        : chats.send(
            a.id,
            { text: a.text, clientMessageId: uid() },
            "delegate",
          );
    });
  expose("task_update", "更新待办", { id, title: text }, (a) =>
    s.patch(own(a.id, "task").id, { title: a.title }),
  );
  expose("task_cancel", "取消任务", { id }, (a) =>
    work.controlTask(own(a.id, "task").id, "cancel"),
  );
  expose(
    "agent_list",
    "已接入后端",
    {},
    () => [...work.runtime.installed(), ...work.runtime.configured()],
    { read: true },
  );
  expose(
    "agent_spawn",
    "派遣尚未开始的任务",
    { id, relation: z.enum(["new", "sub", "worker"]) },
    (a) => work.controlTask(own(a.id, "task").id, "start", a),
  );
  expose("agent_status", "查看派遣进度", { id }, (a) => own(a.id, "task"), {
    read: true,
  });
  expose("agent_send", "提供所需补充信息", { id, note: text }, (a) =>
    work.controlTask(own(a.id, "task").id, "retry", a),
  );
  expose(
    "tree_get",
    "查看梭的行为树、内置事件以及本聊天可见的规则与开关",
    {},
    () => ({ ...work.tree.forAgent(chat), events: eventNames, guide: ruleGuide }),
    { read: true },
  );
  expose(
    "rule_simulate",
    "用样例模拟行为树，无副作用",
    { root: obj, event: obj },
    (a) => tick(a.root, { event: a.event }),
    { read: true },
  );
  expose(
    "tree_evolve",
    "创建或替换行为树规则。definition 结构见 tree_get 返回的 guide；修改前用 rule_simulate 验证，修改已有规则时带上 id、revision 和完整 definition。删除规则用 tree_remove。",
    {
      title: text,
      definition: obj,
      id: id.optional(),
      revision: z.number().optional(),
    },
    (a) => work.tree.save(chat, a.title, a.definition, a.id, a.revision, false),
  );
  expose(
    "tree_remove",
    "删除当前聊天的一条规则及其全部子节点。id 和 revision 来自 tree_get。",
    { id, revision: z.number().int().positive() },
    (a) => work.tree.remove(chat, a.id, a.revision, false),
    {
      effect: "delete",
      approval: (a) => {
        const rule = work.tree.deletionTarget(chat, a.id, a.revision, false);
        return `删除规则「${rule.title}」及其全部子节点`;
      },
    },
  );
  expose(
    "skill_learn",
    '提交说明或 ESM 程序技能。程序技能同时提供 program 与 test：program 导出 main(input) 返回 {status:"ok",data}；test 导出 main() 返回 true；可选 check 导出 main({input,result}) 返回 true；test 与 check 可导入同目录的 ./program.mjs。examples 为 {input,expected} 样例。',
    { ...skillSchema.shape, priorId: id.optional() },
    (a) => work.skills.learn(chat, a, a.priorId, runId),
  );
  expose("skill_test", "在隔离环境执行测试", { id }, (a, active) =>
    work.skills.test(own(a.id, "skill").id, active),
  );
  expose(
    "skill_run",
    "执行程序技能或试运行待验证版本",
    { id, input: obj },
    (a, active) =>
      work.skills.execute(own(a.id, "skill").id, a.input, active, false, true),
  );
  expose(
    "skill_check",
    "使用只读检查器独立核验",
    { id, input: obj, result: obj },
    (a, active) =>
      work.skills.run(
        own(a.id, "skill").id,
        "check",
        { input: a.input, result: a.result },
        active,
      ),
  );
}
