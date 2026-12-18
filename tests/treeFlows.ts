import assert from "node:assert/strict";
import type { BrowserFixture } from "./browser.ts";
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
  checkPageScroll,
}: BrowserFixture) {
  await page.goto(url + "/");
  await page.getByText("你好，我是梭").waitFor();
  assert.deepEqual(await page.context().cookies(), []);
  await button("切换模型").waitFor();
  await page.locator(".pending").waitFor({ state: "hidden" });
  await capture("suo-desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("suo-mobile");
  await button("更多").click();
  await page.getByRole("menuitem", { name: "搜索" }).click();
  await page.getByPlaceholder("搜索聊天和历史消息").waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(new URL(page.url()).searchParams.get("view"), "search");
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
  await page.getByPlaceholder("搜索模型").fill("gpt-4.1");
  await page.getByRole("option", { name: "GPT-4.1", exact: true }).waitFor();
  assert.doesNotMatch(
    await page.getByRole("listbox").innerText(),
    /连接|恢复|查找|刷新|助手|Fixture/,
  );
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
  await button("恢复").click();
  await button("归档").waitFor();
  await page.getByPlaceholder("添加记忆").fill("每周整理笔记");
  await page.getByPlaceholder("选填，方便以后查找").fill("每周整理");
  await page.locator(".create-item select").selectOption("scoped");
  await button("添加").click();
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
  await button("打开自动化").click();
  assert.doesNotMatch(
    await page.locator(".page-content").innerText(),
    /JSON|行为树|沙盒|MCP|ACP|workspace\./,
  );
  await button("新建规则").click();
  assert.equal(await page.locator("textarea.code").count(), 0);
  await page.getByLabel("触发时机").selectOption("calendar.meeting_soon");
  await page.getByPlaceholder("名称").fill("开会前提醒我准备资料");
  await button("保存并启用").click();
  await button("编辑规则").waitFor();
  if (process.env.SUO_SCREENSHOTS)
    await page
      .getByText("已保存", { exact: true })
      .waitFor({ state: "hidden" });
  await capture("suo-automation");
  await button("查看流程图").click();
  await page.getByRole("heading", { name: "行为树", exact: true }).waitFor();
  const forwarding = page.getByRole("switch", { name: "交给主助手" });
  await forwarding.waitFor();
  await page.getByText("所有聊天共享", { exact: true }).waitFor();
  await page.getByText("范围 · 所有聊天", { exact: true }).waitFor();
  await page
    .locator("[data-sonner-toast]")
    .first()
    .waitFor({ state: "hidden" });
  await forwarding.click();
  await page
    .locator('[role=switch][aria-label="交给主助手"][aria-checked=false]')
    .waitFor();
  await forwarding.click();
  await page
    .locator('[role=switch][aria-label="交给主助手"][aria-checked=true]')
    .waitFor();
  await button("在消息分发添加规则").click();
  await page.getByRole("dialog", { name: "添加规则 · 消息分发" }).waitFor();
  assert.equal(await page.getByLabel("名称", { exact: true }).inputValue(), "");
  await page.keyboard.press("Escape");
  await button("新建分支").click();
  const dialog = page.getByRole("dialog", { name: "新建根分支" });
  await dialog.waitFor();
  assert.equal(
    await dialog.getByLabel("名称", { exact: true }).inputValue(),
    "",
  );
  assert.ok(await button("保存并启用").isDisabled());
  await page.getByLabel("适用范围").selectOption("main");
  await dialog.getByLabel("名称", { exact: true }).fill("出差清单");
  await dialog.getByLabel("消息包含").fill("出差");
  await button("发送提醒").click();
  await dialog.getByLabel("提醒内容").fill("记得带上证件");
  await checkDropdowns();
  await capture("suo-new-branch");
  await button("在画布中编辑").click();
  await page.getByRole("heading", { name: "分支设置" }).waitFor();
  assert.equal(await page.getByLabel("所在位置").inputValue(), "root");
  await checkDropdowns();
  await page.setViewportSize({ width: 1024, height: 560 });
  await checkPageScroll("行为树双栏");
  for (const selector of [".tree-canvas", ".tree-inspector"]) {
    const moved = await page.locator(selector).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      const reached =
        element.scrollTop > 0 &&
        element.scrollHeight - element.clientHeight - element.scrollTop < 1;
      element.scrollTop = 0;
      return reached && document.querySelector(".page-scroll")!.scrollTop === 0;
    });
    assert.ok(moved, selector);
  }
  await page.setViewportSize({ width: 320, height: 480 });
  await page.waitForFunction(() => {
    const canvas = document
      .querySelector(".tree-canvas")!
      .getBoundingClientRect();
    const root = document
      .querySelector(".tree-trigger")!
      .getBoundingClientRect();
    return root.left >= canvas.left && root.right <= canvas.right;
  });
  await checkPageScroll("行为树单栏");
  await checkDropdowns();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page
    .getByRole("button", { name: "发送提醒 记得带上证件", exact: true })
    .click();
  await page.locator(".tree-inspector textarea").fill("记得带上证件和充电器");
  await button("模拟").click();
  await page.getByLabel("示例消息").fill("明天出差");
  await button("开始模拟").click();
  await page
    .locator(".tree-result")
    .getByText(/记得带上证件和充电器/)
    .waitFor();
  await page
    .locator("[data-sonner-toast]")
    .first()
    .waitFor({ state: "hidden" });
  await capture("suo-tree");
  await button("保存并启用").click();
  await button("暂停规则").waitFor();
  await button("返回全树").click();
  const custom = page.getByRole("region", { name: "出差清单", exact: true });
  await custom.getByText(/范围 · 主对话/).waitFor();
  await page
    .locator("[data-sonner-toast]")
    .first()
    .waitFor({ state: "hidden" });
  await capture("suo-root");
  const zoom = page.getByRole("status").filter({ hasText: /%/ }).first();
  const initialZoom = await zoom.innerText();
  await button("放大").click();
  assert.notEqual(await zoom.innerText(), initialZoom);
  await button("适应画布").click();
  assert.equal(await zoom.innerText(), initialZoom);
  await button("收起全部").click();
  await button("展开全部").click();
  // Reproduce a single-action rule inside a collapsed branch in this disposable home.
  const probe = core.tree.save("main", "已弃用探测规则", {
    on: "probe.test",
    scope: { conversationId: "main" },
    root: { type: "nothing" },
  });
  const probeName = page
    .getByRole("group", { name: "行为树画布" })
    .getByRole("button", { name: probe.title });
  await probeName.waitFor();
  const map = page.getByRole("group", { name: "行为树画布" });
  const branch = map.getByRole("button", { name: "消息分发", exact: true });
  await branch.click();
  await forwarding.waitFor();
  await branch.click();
  await probeName.waitFor({ state: "hidden" });
  const search = page.getByRole("searchbox", { name: "搜索分支和规则" });
  await search.fill("探测");
  await button(`删除规则「${probe.title}」`).click();
  const confirmDelete = page.getByRole("dialog", {
    name: `删除规则「${probe.title}」？`,
  });
  await confirmDelete.getByText(/主对话/).waitFor();
  await confirmDelete.getByRole("button", { name: "取消" }).click();
  await probeName.waitFor();
  await button("规则列表").click();
  await search.fill("");
  await capture("suo-rule-list");
  await search.fill("探测");
  await page.getByText(probe.title, { exact: true }).click();
  await button("删除规则").waitFor();
  await button("返回全树").click();
  assert.equal(await search.inputValue(), "探测");
  await button("删除规则").click();
  await confirmDelete.waitFor();
  await capture("suo-delete-rule");
  await button("确认删除").click();
  await probeName.waitFor({ state: "hidden" });
  await page.reload();
  await forwarding.waitFor();
  assert.equal(await probeName.count(), 0);
  assert.equal(core.s.get(probe.id), undefined);
  await button("出差清单").click();
  await custom.getByRole("button", { name: "编辑分支" }).click();
  await button("暂停规则").click();
  await button("启用规则").waitFor();
  await page
    .locator(".tree-node")
    .filter({ hasText: "顺序执行" })
    .first()
    .click();
  await button("添加子节点").click();
  await page.getByRole("menuitem", { name: "不执行操作" }).click();
  await button("向左移").click();
  await button("保存修改").click();
  await button("启用规则").waitFor();
  await page.reload();
  await button("启用规则").waitFor();
  await button("返回全树").click();
  await custom.getByText(/范围 · 主对话/).waitFor();
  await custom.getByRole("button", { name: "编辑分支" }).click();
  const silent = page.locator(".tree-node").filter({ hasText: "不执行操作" });
  await silent.click();
  await page.getByLabel("节点类型").selectOption("cooldown");
  const cooldown = page.locator(".tree-node").filter({ hasText: "冷却时间" });
  await cooldown.waitFor();
  await silent.click();
  await button("删除节点").click();
  await page.getByText(/空出的上级节点/).waitFor();
  await button("确认删除").click();
  await silent.waitFor({ state: "hidden" });
  await cooldown.waitFor({ state: "hidden" });
  await button("撤销").click();
  await cooldown.waitFor();
  await silent.waitFor();
  await button("重做").click();
  await button("保存修改").click();
  await button("启用规则").waitFor();
  await page.reload();
  await button("启用规则").waitFor();
  await button("返回全树").click();
  await custom.getByRole("button", { name: "编辑分支" }).click();
  await button("启用规则").waitFor();
  assert.equal(await silent.count(), 0);
  await button("删除分支").click();
  await button("确认删除").click();
  await forwarding.waitFor();
  await custom.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 390, height: 844 });
  await button("新建分支").click();
  await dialog.getByLabel("名称", { exact: true }).fill("报销提示");
  await dialog.getByLabel("消息包含").fill("报销发票");
  await button("发送提醒").click();
  await dialog.getByLabel("提醒内容").fill("记得保留发票原件");
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await capture("suo-branch-mobile");
  await button("保存并启用").click();
  await page.getByRole("switch", { name: "报销提示", checked: true }).waitFor();
  await button("删除分支「报销提示」").click();
  await button("取消").click();
  await button("规则列表").click();
  await checkPageScroll("行为树规则列表");
  await button("删除分支").waitFor();
  await page
    .locator("[data-sonner-toast]")
    .first()
    .waitFor({ state: "hidden" });
  await capture("suo-rule-list-mobile");
  await page.setViewportSize({ width: 1366, height: 900 });
  await button("返回自动化").click();
  await button("返回聊天").click();
  await message.fill("报销发票");
  await message.press("Enter");
  await page.getByText("记得保留发票原件", { exact: true }).waitFor();
  await button("打开自动化").click();
  await button("删除分支").click();
  await page.getByRole("dialog", { name: "删除分支「报销提示」？" }).waitFor();
  await button("确认删除").click();
  await button("删除分支").waitFor({ state: "hidden" });
  await button("返回聊天").click();
  await switchAssistant(/^Fixture$/);
  await button("推理强度").waitFor();
  await button("切换模型").click();
  assert.deepEqual(await page.getByRole("menuitemradio").allTextContents(), [
    "light",
    "pro",
  ]);
  assert.equal(await page.getByRole("menuitem").count(), 0);
  await page.getByRole("menuitemradio", { name: "pro", exact: true }).click();
  await button("切换模型").filter({ hasText: "pro" }).waitFor();
  await button("推理强度").click();
  const radioRows = page.getByRole("menuitemradio");
  await page.getByRole("menuitemradio", { name: "高", exact: true }).waitFor();
  await page.waitForTimeout(200);
  assert.equal(
    await page.getByRole("menuitemradio", { checked: true }).count(),
    1,
  );
  const indents = await radioRows.evaluateAll((rows) =>
    rows.map(
      (row) => row.querySelector(".radio-label")!.getBoundingClientRect().left,
    ),
  );
  assert.equal(new Set(indents).size, 1);
  await capture("suo-effort");
  await page.getByRole("menuitemradio", { name: "高", exact: true }).click();
  await button("推理强度").filter({ hasText: "高" }).waitFor();
  await button("权限模式").click();
  await page.getByRole("menuitemradio", { name: "只读" }).click();
  await button("权限模式").filter({ hasText: "只读" }).waitFor();
  await page.reload();
  await button("推理强度").filter({ hasText: "高" }).waitFor();
  await capture("suo-composer");
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(
    await page
      .locator(".toolbar")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  );
  await button("权限模式").click();
  await page.getByRole("menuitemradio", { name: "只读" }).waitFor();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1366, height: 900 });
  await message.fill("检查当前选项");
  await message.press("Enter");
  await page.getByText("pro high read-only restricted").waitFor();
  await switchAssistant(/ · GPT-4\.1$/);
  await button("权限模式").filter({ hasText: "Auto" }).waitFor();
  console.log("Visual tree and ACP composer passed");
}
