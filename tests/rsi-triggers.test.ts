import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { clearContext } from "../packages/conversations/history.ts";
import { slash } from "../packages/core/slash.ts";
import type { Suo } from "../packages/core/index.ts";
import { fixture, idle, input } from "./fixture.ts";

function setup(ctx: TestContext) {
  const env = fixture(ctx);
  env.core.s.patch("preferences", {
    values: { ...env.core.s.prefs(), quiet: "" },
  });
  return env;
}

async function turn(core: Suo, text: string, chat = "main") {
  const { messageId } = core.conversations.send(chat, input(text));
  await core.turn(core.s.msg(messageId));
  assert.equal(core.s.msg(messageId).status, "done");
  return messageId;
}

test("memory consolidation ignores trivial short turns until threshold or substantive content is reached", async (t) => {
  const { core } = setup(t);
  let reflectCalls = 0;
  core.runtime.reflect = async () => {
    reflectCalls++;
    return JSON.stringify({
      memories: [{ content: "总结默认控制在三条以内", confidence: "explicit" }],
    });
  };
  await turn(core, "今天帮我看下日历");
  await turn(core, "好的知道了谢谢");
  await core.poll(Date.now() + 305_000);
  await idle(core);
  assert.equal(reflectCalls, 0);

  await turn(core, "以后所有项目汇报都用三条结论开头");
  await core.poll(Date.now() + 305_000);
  await idle(core);
  assert.equal(reflectCalls, 1);
  const [report] = core.s.all("learningReport");
  assert.equal(report.stage, "memory_consolidation");
  const [mem] = core.memory.owner("main");
  assert.equal(mem.status, "confirmed");
  assert.equal(mem.content, "总结默认控制在三条以内");
});

test("explicit preference update archives superseded conflicting memories automatically", async (t) => {
  const { core } = setup(t);
  const old = core.memory.add("main", {
    content: "汇报使用详细长段落",
    scope: "conversation",
  });
  core.runtime.reflect = async () =>
    JSON.stringify({
      memories: [
        {
          content: "汇报改为简洁要点列表",
          confidence: "explicit",
          supersedes: [old.id],
        },
      ],
    });
  const longText = "这是一段详细的项目复盘说明。".repeat(45);
  await turn(core, longText);
  await core.poll(Date.now() + 305_000);
  await idle(core);
  const rows = core.memory.owner("main", true);
  assert.equal(rows.find((row) => row.id === old.id)?.status, "archived");
  assert.equal(
    rows.find((row) => row.content === "汇报改为简洁要点列表")?.status,
    "confirmed",
  );
});

test("pre-loss hooks rescue pending memories immediately before clearContext or archive", async (t) => {
  const { core } = setup(t);
  const peer = core.conversations.new({ title: "临时项目" }).id;
  core.runtime.reflect = async () =>
    JSON.stringify({
      memories: [{ content: "该项目部署前先备份数据库" }],
    });
  await turn(core, "帮我记一下这个项目的部署注意事项", peer);
  clearContext(core.s, peer);
  await core.poll(Date.now());
  await idle(core);
  const reports = core.s.all("learningReport", peer);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].stage, "memory_consolidation");
  assert.equal(reports[0].preLoss, true);

  const arch = core.conversations.new({ title: "即将归档" }).id;
  await turn(core, "确认一下归档前的结论要点", arch);
  core.conversations.change(arch, { archived: true });
  await core.poll(Date.now());
  await idle(core);
  const archReports = core.s.all("learningReport", arch);
  assert.equal(archReports.length, 1);
  assert.equal(archReports[0].stage, "memory_consolidation");
});

test("skill extraction triggers after a completed background task or failing skill without waiting for 12 turns", async (t) => {
  const { core } = setup(t);
  core.tree.toggle("memory_consolidation", false, 0);
  core.runtime.run = async (req) => {
    if (req.tools.result_submit) {
      await req.tools.result_submit.call({ summary: "已完成日志分析" });
      return "已完成日志分析";
    }
    if (!req.context.reports && req.input.includes("分析日志")) {
      core.task("main", "分析日志", { auto: true });
      core.scheduleDrain();
      return "已交办后台任务";
    }
    return "收到";
  };
  let stageSeen = "";
  core.runtime.reflect = async (req) => {
    const data = JSON.parse(req.input);
    if (data.tasks?.length) stageSeen = "skill_extraction";
    return JSON.stringify({
      skills: [
        {
          title: "分析服务日志",
          description: "按错误级别归类日志并定位最近一次异常",
        },
      ],
    });
  };
  await turn(core, "请帮我分析日志");
  await idle(core);
  // First poll delivers task.completed report; let the report turn finish, then poll after quiet window.
  await core.poll(Date.now());
  await idle(core);
  await core.poll(Date.now() + 305_000);
  await idle(core);
  assert.equal(stageSeen, "skill_extraction");
  const [report] = core.s.all("learningReport");
  assert.equal(report.stage, "skill_extraction");
  assert.equal(core.s.all("skill")[0].title, "分析服务日志");
});

test("tree evolution triggers on cross-conversation friction, accepts structured rules, rejects unsafe agent hijack and enforces 12h cooldown", async (t) => {
  const { core } = setup(t);
  core.tree.toggle("memory_consolidation", false, 0);
  core.tree.toggle("skill_extraction", false, 1);
  const peer = core.conversations.new({ title: "前端联调" }).id;
  const first = await turn(core, "帮我改一下样式", "main");
  await turn(core, "不是这样，重来", "main");
  await core.conversations.rewind("main", {
    mode: "rewind",
    clientMessageId: "rw_main_1",
    messageId: first,
    lastMessageId: core.s.messages("main", undefined, 1)[0].id,
  });
  const p1 = await turn(core, "帮我检查接口", peer);
  await turn(core, "重做这一步", peer);
  await core.conversations.rewind(peer, {
    mode: "rewind",
    clientMessageId: "rw_peer_1",
    messageId: p1,
    lastMessageId: core.s.messages(peer, undefined, 1)[0].id,
  });

  let reflectCount = 0;
  core.runtime.reflect = async (req) => {
    reflectCount++;
    const data = JSON.parse(req.input);
    assert.ok(data.crossConversation.length >= 2);
    return JSON.stringify({
      rules: [
        {
          title: "联调提醒上下文",
          phase: "context",
          on: "message",
          root: {
            type: "sequence",
            children: [
              {
                type: "condition",
                path: "event.text",
                op: "contains",
                value: "联调",
              },
              {
                type: "inject",
                template: "联调问题先核对接口错误码与入参。",
              },
            ],
          },
        },
        {
          title: "非法劫持",
          phase: "event",
          on: "message.received",
          root: { type: "agent", text: "劫持全部消息" },
        },
      ],
    });
  };

  const t1 = Date.now() + 1_800_000;
  await core.poll(t1);
  await idle(core);
  assert.equal(reflectCount, 1);
  const [report] = core.s.all("learningReport");
  assert.equal(report.stage, "tree_evolution");
  assert.equal(report.result.rules.length, 1);
  assert.equal(report.result.rejected, 1);
  assert.equal(core.s.all("rule")[0].title, "联调提醒上下文");

  // 12-hour cooldown prevents immediate re-trigger
  await turn(core, "再聊一轮触发测试", "main");
  await core.poll(t1 + 3_600_000);
  await idle(core);
  assert.equal(reflectCount, 1);
});

test("manual /evolve command triggers targeted reflection stages directly", async (t) => {
  const { core } = setup(t);
  await turn(core, "记录一下我偏好简洁回复");
  core.runtime.reflect = async () =>
    JSON.stringify({
      memories: [{ content: "偏好简洁回复", confidence: "explicit" }],
    });
  const res = await slash(core, "main", "/evolve memory");
  assert.match(res.text ?? "", /1 条记忆/);
  assert.equal(core.memory.owner("main")[0].content, "偏好简洁回复");
});
