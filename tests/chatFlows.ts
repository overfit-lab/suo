import { checkCodeColors } from "./codeColors.ts";
import assert from "node:assert/strict";
import { backend, reply, failure, type Payload } from "./chatStream.ts";
import type { BrowserFixture } from "./browser.ts";
export async function chatFlows({
  page,
  message,
  button,
  core,
  url,
  errors,
  capture,
  checkPageScroll,
}: BrowserFixture) {
  await page.emulateMedia({ colorScheme: "light" });
  const thread = core.conversations.new({ title: "客户会准备" });
  const agenda =
    "### 周四客户会议程\n\n**14:00 – 14:05**　确认这次试用的目标。\n\n**14:05 – 14:20**　演示新流程，请客户挑一个真实案例走一遍。\n\n**14:20 – 14:30**　敲定试用范围、双方负责人和下次回访时间。";
  const note = core.conversations.file(
    thread.id,
    "周四客户会议程.md",
    Buffer.from(agenda),
    true,
  );
  function pair(question: string, text: string, files: string[] = []) {
    const prompt = core.s.add(thread.id, "user", question, {}, "web");
    return core.s.add(thread.id, "assistant", text, {
      replyTo: prompt.id,
      files,
    });
  }
  pair(
    "帮我过一遍周四的安排。",
    "上午有产品周会，下午两点和客户碰面。两场会议之间留了两个小时。",
  );
  const kept = pair(
    "下午那场我只留了半小时，主要想把试用的事定下来。",
    "建议把最后十分钟留给试用安排。演示只选一个场景，其他问题记下来，会后再跟进。",
  );
  pair("好，帮我排个议程，再整理一份可以发给同事的文件。", agenda, [note.id]);
  const previous = pair(
    "我开场怎么说比较自然？",
    "可以从他们上次提到的问题开始。\n\n“上次你们说，每周核对报价要花掉大半天。今天我们就拿一份实际报价试一下，看看哪几步能省下来。最后留十分钟，一起定一下先让谁试、试多久。”",
  );
  await page.goto(url + "/chats/" + thread.id);
  await page.getByText("周四客户会议程.md").waitFor();
  const jumps = page.locator(".timeline button");
  assert.equal(await jumps.count(), 4);
  await jumps.first().click();
  await page.waitForFunction(
    () => document.querySelector(".log")!.scrollTop < 2,
  );
  await button("打开行为树").click();
  await button("返回聊天").click();
  assert.ok(await page.locator(".log").evaluate((el) => el.scrollTop < 2));
  await jumps.last().click();
  await page.waitForFunction(() => {
    const log = document.querySelector(".log")!;
    return (
      log.scrollTop > 0 &&
      log.scrollHeight - log.clientHeight - log.scrollTop < 2
    );
  });
  await page.mouse.move(0, 0);
  await capture("suo-thread");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await capture("suo-thread-mobile");
  await page.setViewportSize({ width: 1366, height: 900 });
  await message.fill("独立的未发草稿");
  const question = page
    .locator(".log article.user")
    .filter({ hasText: "好，帮我排个议程" });
  await question.getByRole("button", { name: "修改", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "修改消息", exact: true });
  assert.match(await editor.inputValue(), /排个议程/);
  await editor.fill("帮我排个议程，最后留五分钟答疑。");
  await capture("suo-edit");
  await button("取消").click();
  assert.equal(core.s.messages(thread.id).at(-1)?.id, previous.id);
  await question.getByRole("button", { name: "修改", exact: true }).click();
  await editor.fill("帮我排个议程，最后留五分钟答疑。");
  await button("保存并重发").click();
  await page
    .locator(".log .assistant")
    .filter({ hasText: "五分钟答疑" })
    .waitFor();
  assert.equal(await message.inputValue(), "独立的未发草稿");
  assert.equal(core.s.messages(thread.id).length, 6);
  assert.equal(core.s.messages(thread.id)[3].id, kept.id);
  assert.equal(await page.getByText("我开场怎么说比较自然？").count(), 0);
  assert.equal(new URL(page.url()).pathname, "/chats/" + thread.id);
  await page
    .locator("#msg-" + kept.id)
    .getByRole("button", { name: "回退到这里" })
    .click();
  await button("确认回退").click();
  await page
    .locator(".log .assistant")
    .filter({ hasText: "五分钟答疑" })
    .waitFor({ state: "hidden" });
  assert.equal(core.s.messages(thread.id).at(-1)?.id, kept.id);
  const failed = core.s.add(
    thread.id,
    "user",
    "重写议程",
    { files: [note.id], replyTo: kept.id },
    "web",
    "failed",
  );
  core.s.add(thread.id, "system", "连接意外中断", {
    error: true,
    replyTo: failed.id,
  });
  await page.locator(".log .system").getByText("连接意外中断").waitFor();
  await page
    .locator("#msg-" + failed.id)
    .getByRole("button", { name: "回退到这里" })
    .click();
  await button("取消").click();
  assert.equal(await message.inputValue(), "独立的未发草稿");
  await page
    .locator("#msg-" + failed.id)
    .getByRole("button", { name: "回退到这里" })
    .click();
  await button("确认回退").click();
  await page.locator(".composer").getByText(note.title).waitFor();
  await page
    .locator(".composer blockquote")
    .filter({ hasText: "最后十分钟" })
    .waitFor();
  assert.equal(await message.inputValue(), failed.text);
  assert.equal(core.s.messages(thread.id).at(-1)?.id, kept.id);
  await page.locator(".composer").getByText(note.title).click();
  await button("取消引用").click();
  await message.fill("");
  const prompt = core.s.add(
    thread.id,
    "user",
    "请重新试一次",
    {},
    "web",
    "failed",
  );
  core.s.add(thread.id, "system", "连接中断", {
    error: true,
    replyTo: prompt.id,
  });
  await page
    .locator(".system")
    .getByRole("button", { name: "重新生成" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "重新生成" })
    .click();
  await page
    .locator(".log .assistant")
    .filter({ hasText: prompt.text })
    .waitFor();
  await page.reload();
  await page
    .locator(".log .assistant")
    .filter({ hasText: prompt.text })
    .waitFor();
  assert.equal(await page.locator(".log .system").count(), 0);
  assert.equal(core.s.messages(thread.id).length, 6);
  console.log(
    "Edit, rewind, restore attachments and quotes, and regenerate in the same chat passed",
  );
  await page.setViewportSize({ width: 320, height: 400 });
  await message.fill("很长的输入".repeat(300));
  assert.ok(
    await page.evaluate(() => {
      const log = document.querySelector(".log")!.getBoundingClientRect();
      const composer = document
        .querySelector(".composer")!
        .getBoundingClientRect();
      const input = document.querySelector(".composer textarea")!;
      return (
        log.height > 40 &&
        log.bottom <= composer.top + 1 &&
        composer.bottom <= innerHeight &&
        input.scrollHeight > input.clientHeight &&
        document.body.scrollWidth === innerWidth
      );
    }),
  );
  await message.fill("");
  const snippet = 'const limit = 3\nif (limit < 5) console.log("继续") // 示例';
  const wideTable = Array.from({ length: 10 }, (_, index) => `列 ${index + 1}`);
  core.s.add(
    thread.id,
    "assistant",
    [
      "|" + wideTable.join("|") + "|",
      "|" + wideTable.map(() => "---").join("|") + "|",
      "|" + wideTable.join("|") + "|",
      "",
      "```js",
      snippet,
      "```",
      "",
      "```",
      "x".repeat(400),
      "```",
    ].join("\n"),
  );
  const code = page.locator(".log pre code").filter({ hasText: "const limit" });
  await checkCodeColors(code, "const", "limit", "3", '"继续"', "// 示例");
  assert.equal(await code.textContent(), snippet + "\n");
  await page.locator(".log .markdown pre").last().waitFor();
  for (const selector of ["pre", "table"]) {
    assert.ok(
      await page
        .locator(`.log .markdown ${selector}`)
        .last()
        .evaluate((element) => {
          element.scrollLeft = element.scrollWidth;
          return (
            element.scrollLeft > 0 &&
            element.getBoundingClientRect().right <= innerWidth
          );
        }),
      selector,
    );
  }
  assert.ok(
    await page
      .locator(".log")
      .evaluate((element) => element.scrollWidth === element.clientWidth),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  const long = core.conversations.new({ title: "跨窗口回退" });
  const retain = core.s.add(long.id, "assistant", "保留开场");
  const questionToRemove = core.s.add(long.id, "user", "从旧页撤回", {}, "web");
  core.s.tx(() => {
    for (let i = 0; i < 101; i++)
      core.s.add(long.id, "assistant", `旧页内容 ${i}`);
  });
  await page.goto(url + "/chats/" + long.id);
  await button("加载更早的消息").click();
  await page
    .locator("#msg-" + questionToRemove.id)
    .getByRole("button", { name: "回退到这里" })
    .click();
  const other = await page.context().newPage();
  await other.goto(page.url());
  const sendFromOtherTab = other.getByRole("textbox", {
    name: "消息",
    exact: true,
  });
  await sendFromOtherTab.fill("不能误删的新消息");
  await sendFromOtherTab.press("Enter");
  await other
    .locator(".assistant")
    .filter({ hasText: "不能误删的新消息" })
    .waitFor();
  await button("确认回退").click();
  await page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "聊天中有新消息" })
    .waitFor();
  assert.equal(core.s.messages(long.id, undefined, 200).length, 105);
  await page
    .locator(".log .assistant")
    .filter({ hasText: "不能误删的新消息" })
    .waitFor();
  assert.equal(await page.locator(".log article").count(), 105);
  await other.getByRole("button", { name: "加载更早的消息" }).click();
  await other
    .locator("#msg-" + retain.id)
    .getByRole("button", { name: "回退到这里" })
    .click();
  await other.getByRole("button", { name: "确认回退" }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".log article").length === 1,
  );
  assert.equal(
    await page.locator(".log article").getAttribute("id"),
    "msg-" + retain.id,
  );
  await other.close();
  await page.bringToFront();
  await button("更多").click();
  await page.getByRole("menuitem", { name: "新建聊天" }).click();
  await page.getByText("在这里开始一段新的对话").waitFor();
  assert.deepEqual(errors, []);
  console.log("Long conversation navigation and mobile chat creation passed");
  await page.setViewportSize({ width: 320, height: 720 });
  await button("更多").click();
  await page.getByRole("menuitem", { name: "任务" }).click();
  for (const title of [
    "日程",
    "收件箱",
    "行为树",
    "记忆",
    "设置",
    "搜索",
    "文件",
    "已归档",
    "任务",
  ]) {
    await button("切换页面").click();
    if (title === "行为树")
      assert.equal(
        await page.getByRole("menuitem", { name: "自动化" }).count(),
        0,
      );
    await page.getByRole("menuitem", { name: title, exact: true }).click();
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    for (const [width, height] of [
      [320, 400],
      [844, 390],
      [1024, 560],
      [1366, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await checkPageScroll(`${title} ${width}x${height}`);
    }
    await page.setViewportSize({ width: 320, height: 720 });
  }
  await button("返回聊天").click();
  await message.waitFor();
  await message.fill("/advanced");
  await message.press("Enter");
  await page.getByRole("heading", { name: "高级配置" }).waitFor();
  for (const [width, height] of [
    [320, 400],
    [844, 390],
    [1024, 560],
    [1366, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await checkPageScroll(`高级配置 ${width}x${height}`);
  }
  await button("返回聊天").click();
  assert.deepEqual(errors, []);
  console.log(
    "Page scroll, dropdown alignment and navigation passed across four viewport sizes",
  );
}

export async function receiptFlow({
  page,
  core,
  message,
  url,
  errors,
  capture,
}: BrowserFixture) {
  const original = globalThis.fetch;
  core.runtime.setKey("opencode-go", "fixture");
  const thread = core.conversations.new({ title: "核对资料", backend });
  let round = 0;
  const gate = Promise.withResolvers<void>();
  globalThis.fetch = async (url, init) => {
    const req = new Request(url, init);
    if (new URL(req.url).hostname !== "opencode.ai") return original(url, init);
    const body = (await req.json()) as Payload;
    if (!body.tools?.length) return reply("已查阅资料");
    round++;
    if (round === 2) await gate.promise;
    if (round <= 3)
      return reply([{ name: "history_search", args: { query: "客户会" } }]);
    if (round === 4) return failure();
    return reply("查完了，当前聊天里还没有客户会的记录。");
  };
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url + "/chats/" + thread.id);
    await message.fill("找一下之前提过的客户会");
    await message.press("Enter");
    const progress = page.getByRole("list", { name: "操作进度" });
    await progress.getByText("搜索聊天记录").waitFor();
    await progress.getByText(/找到 \d+ 条/).waitFor();
    await capture("suo-progress");
    gate.resolve();
    const response = page
      .locator(".log .assistant")
      .filter({ hasText: "查完了" });
    await response.getByRole("button", { name: /查看 3 步操作/ }).click();
    await response.getByText(/自动恢复 1 次/).waitFor();
    await response.getByText(/连续尝试 3 次/).waitFor();
    assert.equal(
      await page.getByText(/参考了之前的聊天|查看原文 \d/).count(),
      0,
    );
    await response.getByRole("button", { name: "查看用量" }).click();
    await page.getByText(/包含 1 次摘要请求/).waitFor();
    assert.equal(round, 5);
    assert.deepEqual(errors, []);
    await capture("suo-recovery");
    console.log("Long task recovery and repeated action details passed");
  } finally {
    gate.resolve();
    globalThis.fetch = original;
    core.runtime.setKey("opencode-go", "");
  }
}
