import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserFixture } from "./browser.ts";
export async function managementFlows({
  page,
  button,
  message,
  url,
  core,
  home,
  capture,
  checkPageScroll,
}: BrowserFixture) {
  await page.setViewportSize({ width: 1366, height: 900 });
  const chat = core.conversations.new({ title: "周末计划" });
  await page.goto(url + "/chats/" + chat.id);
  await message.fill("继续刚才的安排");
  await button("打开设置").click();
  await button("助手").click();
  await page.getByRole("combobox", { name: "默认助手" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "模型服务", exact: true }).count(),
    1,
  );
  await button("个性设定").click();
  await button("编辑性格与协作方式").click();
  await page
    .getByRole("textbox", { name: "性格与协作方式" })
    .fill("先给我两种选择，列出各自的优缺点。");
  await button("保存设定").click();
  await page
    .getByText("先给我两种选择，列出各自的优缺点。", { exact: true })
    .waitFor();
  assert.match(readFileSync(join(home, "SOUL.md"), "utf8"), /两种选择/);
  await button("编辑关于我").click();
  await page
    .getByRole("textbox", { name: "关于我" })
    .fill("我住在东京，周末经常去徒步。");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("dialog", { name: "放弃本次修改？" });
  await discard.getByRole("button", { name: "取消" }).click();
  await button("保存设定").click();
  await page
    .getByText("我住在东京，周末经常去徒步。", { exact: true })
    .waitFor();
  await page.reload();
  await page
    .getByText("我住在东京，周末经常去徒步。", { exact: true })
    .waitFor();
  await capture("suo-profile");
  await button("记忆与学习").click();
  await button("管理记忆").click();
  await button("返回设置").click();
  await page.getByRole("combobox", { name: "学习新做法" }).waitFor();
  await button("模型服务").click();
  await button("Groq").click();
  await button("返回模型服务").waitFor();
  const providerLink = page.url();
  await page.getByLabel("API Key", { exact: true }).fill("fixture-only");
  await page.keyboard.press("Escape");
  await button("取消").click();
  assert.equal(
    await page.getByLabel("API Key", { exact: true }).inputValue(),
    "fixture-only",
  );
  await button("返回模型服务").click();
  await button("放弃修改").click();
  await button("Groq").waitFor();
  await button("Groq").click();
  await button("个性设定").click();
  await button("返回聊天").waitFor();
  await page.keyboard.press("Escape");
  await message.waitFor();
  assert.equal(await message.inputValue(), "继续刚才的安排");
  const first = core.s.inbox(
    chat.id,
    "周六的路线已整理好",
    "从高尾山口出发，步行到山顶大约需要 90 分钟。",
  );
  core.s.inbox(chat.id, "明天早上 8 点出发", "记得带上水和雨衣。");
  const consent = core.approval(chat.id, "mcp", "发送行程", {
    name: "fixture",
  });
  await button("打开收件箱").click();
  const notice = page.getByRole("article", { name: first.title });
  await notice.getByRole("button", { name: "标为已读" }).click();
  await notice.getByRole("button", { name: "标为未读" }).waitFor();
  await button("归档已读").click();
  await notice.waitFor({ state: "hidden" });
  await button("拒绝").waitFor();
  assert.equal(core.s.need(consent.id).status, "pending");
  await button("拒绝").click();
  await page.getByRole("tab", { name: "已归档" }).click();
  await notice.getByRole("button", { name: "移回收件箱" }).click();
  await page.getByRole("tab", { name: "全部通知" }).click();
  await notice.getByRole("button", { name: "标为未读" }).click();
  await page.getByRole("tab", { name: /未读/ }).click();
  await notice.getByRole("button", { name: "归档" }).click();
  await notice.waitFor({ state: "hidden" });
  await page.reload();
  await page.getByRole("tab", { name: "已归档" }).click();
  await notice.getByRole("button", { name: "移回收件箱" }).click();
  await page.getByRole("tab", { name: "全部通知" }).click();
  await notice.waitFor();
  const task = core.task(chat.id, "核对徒步装备", { goal: "检查雨衣和饮用水" });
  core.controlTask(task.id, "complete");
  const item = core.s.inbox(chat.id, "核对已完成", "查看装备清单", {
    task: task.id,
  });
  await page
    .getByRole("article", { name: item.title })
    .getByRole("button", { name: "查看任务" })
    .click();
  await page.getByRole("tab", { name: "已结束", selected: true }).waitFor();
  await page.getByText("检查雨衣和饮用水", { exact: true }).waitFor();
  await button("返回收件箱").click();
  await notice.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkPageScroll("收件箱");
  await capture("suo-inbox");
  await notice.getByRole("button", { name: "查看来源" }).click();
  await message.waitFor();
  assert.equal(await message.inputValue(), "继续刚才的安排");
  await page.setViewportSize({ width: 1366, height: 900 });
  const original = core.runtime.run;
  try {
    const check = core.task(chat.id, "检查徒步路线", {
      auto: true,
      budget: 1,
      notify: "none",
    });
    let calls = 0;
    core.runtime.run = async (request) => {
      if (request.context.title !== check.title) return original(request);
      request.budget!.request();
      if (++calls === 1) request.budget!.request();
      await request.tools.result_submit.call({ summary: "已核对路线" });
      return "已核对路线";
    };
    await core.background(check);
    await button("打开任务").click();
    const card = page.getByRole("region", { name: check.title });
    await card.getByText("本轮额度已用完", { exact: true }).waitFor();
    await card.getByRole("button", { name: "继续执行" }).click();
    await card.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "已结束" }).click();
    await card.getByText("已核对路线", { exact: true }).first().waitFor();
    assert.equal(calls, 2);
  } finally {
    core.runtime.run = original;
  }
  await page.goto(providerLink);
  const key = page.getByLabel("API Key", { exact: true });
  await key.fill("unsaved-key");
  await button("返回模型服务").click();
  await button("取消").click();
  assert.equal(await key.inputValue(), "unsaved-key");
  await button("返回模型服务").click();
  await button("放弃修改").click();
  await button("Groq").waitFor();
  console.log("Profile, keyboard navigation and inbox management passed");
}
