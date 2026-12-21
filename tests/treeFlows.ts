import assert from "node:assert/strict";
import type { BrowserFixture } from "./browser.ts";
import { canvasFlows } from "./canvasFlows.ts";
export async function treeFlows({
  page,
  message,
  button,
  core,
  url,
  assistantSettings,
  switchAssistant,
  capture,
  checkDropdowns,
}: BrowserFixture) {
  await page.goto(url + "/");
  await page.getByText("你好，我是梭").waitFor();
  assert.deepEqual(await page.context().cookies(), []);
  await button("切换模型").waitFor();
  await page.locator(".pending").waitFor({ state: "hidden" });
  await capture("suo-desktop");
  await button("探索行为树").click();
  await page.getByRole("group", { name: "行为树画布" }).waitFor();
  await button("返回聊天").click();
  const filter = page.getByRole("textbox", { name: "筛选聊天" });
  await filter.fill("主对话");
  await button("搜索历史消息").click();
  const search = page.getByRole("textbox", { name: "搜索聊天和历史消息" });
  assert.equal(await search.inputValue(), "主对话");
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await message.waitFor();
  await button("打开设置").click();
  const category = page.getByRole("searchbox", { name: "查找设置分类" });
  await category.fill("个性");
  await category.press("Enter");
  await page.getByRole("heading", { name: "个性设定" }).waitFor();
  await button("返回聊天").click();
  await message.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("suo-mobile");
  await button("更多").click();
  await page.getByRole("menuitem", { name: "搜索" }).click();
  await page.getByPlaceholder("搜索聊天和历史消息").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(new URL(page.url()).pathname, "/search");
  await page.reload();
  await page.getByPlaceholder("搜索聊天和历史消息").waitFor();
  await page.goBack();
  await message.waitFor();
  await page.goForward();
  await page.getByRole("heading", { name: "搜索" }).waitFor();
  await button("返回聊天").click();
  await button("展开侧栏").click();
  await button("收起侧栏").click();
  await button("更多").click();
  await page.getByRole("menuitem", { name: "聊天详情" }).click();
  await page.getByRole("dialog", { name: "聊天详情" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await message.fill("/");
  await message.press("ArrowDown");
  await message.press("Enter");
  await page.getByRole("heading", { name: "日程", exact: true }).waitFor();
  await button("返回聊天").click();
  await message.fill("/");
  assert.doesNotMatch(
    await page.locator(".commands").innerText(),
    /agent|mcp|config|doctor/i,
  );
  await page
    .locator(".commands")
    .getByRole("option")
    .filter({ hasText: "设置" })
    .click();
  await page.getByRole("heading", { name: "通用" }).waitFor();
  await checkDropdowns();
  await page.getByRole("combobox", { name: "设置分类" }).click();
  await page.getByRole("option", { name: "记忆与学习" }).click();
  await page.getByRole("combobox", { name: "学习新做法" }).waitFor();
  await page.getByRole("combobox", { name: "设置分类" }).click();
  await page.getByRole("option", { name: "跟进与额度" }).click();
  const quotas = page.getByRole("group", { name: "运行额度" });
  await quotas.waitFor();
  assert.equal(await quotas.getByPlaceholder("不限").count(), 4);
  const hints = quotas.getByRole("combobox", { name: "提醒助手剩余调用次数" });
  await hints.click();
  await page.getByRole("option", { name: "每次调用" }).click();
  await hints.filter({ hasText: "每次调用" }).waitFor();
  const depth = quotas.getByRole("textbox", { name: "最多委派层数" });
  await depth.fill("1");
  await depth.press("Enter");
  const workers = quotas.getByRole("textbox", { name: "目录任务并发上限" });
  await workers.fill("7");
  await workers.blur();
  const tokenLimit = quotas.getByRole("textbox", { name: "每轮词元上限" });
  async function changeLimit(value: string) {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/actions") &&
        response.request().postDataJSON()?.args?.values?.tokens === value,
    );
    await tokenLimit.fill(value);
    await tokenLimit.blur();
    assert.ok((await saved).ok());
    await page.reload();
    assert.equal(await tokenLimit.inputValue(), value);
  }
  await changeLimit("30000");
  assert.equal(await depth.inputValue(), "1");
  assert.equal(await workers.inputValue(), "7");
  await workers.fill("");
  await workers.blur();
  await hints.filter({ hasText: "每次调用" }).waitFor();
  await hints.click();
  await page.getByRole("option", { name: "关闭", exact: true }).click();
  await depth.fill("");
  await depth.blur();
  await changeLimit("");
  await tokenLimit.scrollIntoViewIfNeeded();
  await capture("suo-usage-settings");
  await page.getByRole("combobox", { name: "设置分类" }).click();
  await page.getByRole("option", { name: "记忆与学习" }).click();
  await checkDropdowns();
  await page.getByRole("combobox", { name: "学习新做法" }).click();
  await page.getByRole("option", { name: "先审核" }).click();
  await page
    .getByRole("combobox", { name: "学习新做法" })
    .filter({ hasText: "先审核" })
    .waitFor();
  assert.equal(core.s.prefs()["learning.mode"], "review_first");
  await page.getByRole("combobox", { name: "学习新做法" }).click();
  await page.getByRole("option", { name: "允许学习" }).click();
  await page
    .getByRole("combobox", { name: "学习新做法" })
    .filter({ hasText: "允许学习" })
    .waitFor();
  await button("返回聊天").click();
  await message.fill("待办 交付报告");
  await message.press("Enter");
  await page.getByText("已添加待办「交付报告」。").waitFor();
  await capture("suo-reply");
  await page.setViewportSize({ width: 1366, height: 900 });
  await button("切换模型").click();
  await page.getByRole("menuitem", { name: /^模型/ }).hover();
  await page.getByPlaceholder("筛选模型…").fill("gpt-4.1");
  await page.getByRole("menuitemradio", { name: "GPT-4.1", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await assistantSettings();
  await button("重新查找").click();
  await page
    .locator("[data-sonner-toast]")
    .filter({ hasText: /找到/ })
    .waitFor();
  await button("返回聊天").click();
  await button("打开任务").click();
  await page.getByRole("heading", { name: "任务", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await capture("suo-tasks");
  await button("确认完成").click();
  await page.getByRole("tab", { name: "已结束" }).click();
  await page.getByText("用户确认完成").waitFor();
  await button("返回聊天").click();
  await message.fill("未发送草稿");
  await button("另开聊天").click();
  await page.getByText("在这里开始一段新的对话").waitFor();
  assert.equal(await message.inputValue(), "");
  await message.fill("记住 我喜欢乌龙茶");
  await message.press("Enter");
  await page.getByText(/记下了，我喜欢/).waitFor();
  await page.getByText("记忆", { exact: true }).click();
  await page.getByText("我喜欢乌龙茶", { exact: true }).waitFor();
  await button("确认").click();
  await button("归档").click();
  await page
    .getByRole("group", { name: "记忆状态" })
    .getByRole("button", { name: "已归档" })
    .click();
  await button("恢复").click();
  await button("全部").click();
  await button("归档").waitFor();
  await button("添加记忆").click();
  await page.getByPlaceholder("添加记忆").fill("每周整理笔记");
  await page.getByPlaceholder("选填，方便以后查找").fill("每周整理");
  await page.locator(".create-item select").selectOption("scoped");
  await button("添加").click();
  await button("添加记忆").waitFor();
  await page.getByText("每周整理笔记", { exact: true }).waitFor();
  await page.getByLabel("查找记忆").fill("整理");
  await page.getByText("共 1 条").waitFor();
  await capture("suo-memory");
  await button("返回聊天").click();
  await page.locator(".chatlist").getByText("主对话", { exact: true }).click();
  await page.getByText("已添加待办「交付报告」。").waitFor();
  assert.equal(await message.inputValue(), "未发送草稿");
  await button("从这里创建分支").first().click();
  await page.getByText(/分支起点/).waitFor();
  assert.equal(await button("打开自动化").count(), 0);
  await button("打开行为树").click();
  const canvas = page.getByRole("group", { name: "行为树画布" });
  await canvas.getByRole("button", { name: "事件调度", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, "/tree");
  await button("添加子节点").click();
  const details = page.getByRole("complementary", { name: "节点详情" });
  await details
    .getByLabel("名称", { exact: true })
    .fill("日程到期提醒我准备资料");
  await details.getByLabel("触发时机").selectOption("schedule.due");
  await details.getByLabel("适用范围").selectOption("");
  await details.getByLabel("提醒内容").fill("日程即将开始，请准备资料。");
  await button("创建节点").click();
  await details
    .getByRole("switch", { name: "日程到期提醒我准备资料", checked: true })
    .waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "行为树", exact: true }).waitFor();
  await canvasFlows({ page, button, capture, checkDropdowns, core });
  await button("返回聊天").click();
  await message.fill("报销发票");
  await message.press("Enter");
  await page.getByText("发票已登记", { exact: true }).waitFor();
  assert.equal(
    await page.getByText("记得保留发票原件", { exact: true }).count(),
    0,
  );
  assert.ok(core.s.all("inbox").some((r) => r.body === "记得保留发票原件"));
  await message.fill("/rule list");
  await message.press("Enter");
  const branch = canvas.getByRole("button", { name: "报销提示", exact: true });
  await branch.click();
  await button("删除节点").click();
  await page.getByRole("dialog", { name: "删除节点「报销提示」？" }).waitFor();
  await button("确认删除").click();
  await branch.waitFor({ state: "hidden" });
  await button("返回聊天").click();
  await switchAssistant(/^Fixture$/);
  await button("切换模型").click();
  await page.getByRole("menuitem", { name: /^模型/ }).hover();
  assert.deepEqual(await page.getByRole("menuitemradio").allTextContents(), [
    "light",
    "pro",
  ]);
  await page.getByRole("menuitemradio", { name: "pro", exact: true }).click();
  await button("切换模型").filter({ hasText: "pro" }).waitFor();
  await button("切换模型").click();
  await page.getByRole("menuitem", { name: /^思考强度/ }).hover();
  await page.getByRole("menuitemradio", { name: "高", exact: true }).waitFor();
  await page.waitForTimeout(200);
  assert.equal(
    await page.getByRole("menuitemradio", { checked: true }).count(),
    1,
  );
  await capture("suo-effort");
  await page.getByRole("menuitemradio", { name: "高", exact: true }).click();
  await button("切换模型").filter({ hasText: "高" }).waitFor();
  await button("权限模式").click();
  await page.getByRole("menuitemradio", { name: "Plan" }).click();
  await button("权限模式").filter({ hasText: "Plan" }).waitFor();
  await page.reload();
  await button("切换模型").filter({ hasText: "高" }).waitFor();
  await capture("suo-composer");
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(
    await page
      .locator(".toolbar")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  );
  await button("权限模式").click();
  await page.getByRole("menuitemradio", { name: "Plan" }).waitFor();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1366, height: 900 });
  await message.fill("检查当前选项");
  await message.press("Enter");
  await page.getByText("pro high read-only restricted").waitFor();
  await switchAssistant(/ · GPT-4\.1$/);
  await button("权限模式").filter({ hasText: "Plan" }).waitFor();
  await button("权限模式").click();
  await page.getByRole("menuitemradio", { name: "Auto" }).click();
  await button("确认切换").click();
  await button("权限模式").filter({ hasText: "Auto" }).waitFor();
  console.log("Visual tree and ACP composer passed");
}
