import { defaultProjectId } from "../packages/contracts/project.ts";
import { checkCodeColors } from "./codeColors.ts";
import { qqSettingsFlow } from "./qqSettingsFlow.ts";
import { personalSkill } from "./personalSkill.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { BrowserFixture } from "./browser.ts";
export async function workspaceFlows({
  page,
  message,
  button,
  core,
  url,
  errors,
  root,
  capture,
  checkDropdowns,
  checkPageScroll,
}: BrowserFixture) {
  await button("打开行为树").click();
  await button("返回聊天").click();
  await button("打开设置").click();
  assert.doesNotMatch(
    await page.locator(".page-content").innerText(),
    /MCP|ACP|沙盒|history_search|bubblewrap/,
  );
  await page.getByRole("heading", { name: "通用" }).waitFor();
  await page.mouse.move(0, 0);
  await checkDropdowns();
  await capture("suo-settings");
  await page.getByLabel("你的称呼").fill("小梭");
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/actions") && response.ok(),
  );
  await page.getByLabel("你的称呼").press("Enter");
  await saved;
  assert.equal(core.s.prefs().name, "小梭");
  await page.getByRole("radio", { name: "深色" }).click();
  await page.locator("html[data-theme=dark]").waitFor();
  await page.waitForTimeout(250);
  await page.setViewportSize({ width: 320, height: 720 });
  await checkDropdowns();
  await capture("suo-settings-mobile");
  await page.getByRole("radio", { name: "跟随系统" }).click();
  await page.locator("html[data-theme=light]").waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("combobox", { name: "时区" }).click();
  await page.getByPlaceholder("搜索时区").fill("Tokyo");
  await page.getByRole("option", { name: "Asia/Tokyo" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  await qqSettingsFlow({ page, button, checkPageScroll });
  await button("项目").click();
  const quota = page.getByLabel("空间配额（MB）");
  assert.equal(await quota.inputValue(), "1024");
  await page.getByText("已用 0 MB。", { exact: false }).waitFor();
  await quota.fill("64");
  await quota.press("Enter");
  await button("更改位置").click();
  const workspace = join(root, "工作区");
  await page.getByRole("textbox", { name: "更改默认项目目录" }).fill(workspace);
  await button("保存位置").click();
  await page
    .getByRole("group", { name: "默认项目" })
    .getByText(workspace, { exact: true })
    .waitFor();
  assert.equal(core.s.need(defaultProjectId).quotaMB, 64);
  await button("助手").click();
  await page.getByRole("combobox", { name: "默认助手" }).waitFor();
  await checkDropdowns();
  await button("联网").click();
  const searchService = page.getByRole("combobox", {
    name: "搜索服务",
    exact: true,
  });
  await searchService.click();
  await page.getByRole("option", { name: "关闭搜索" }).click();
  await searchService.filter({ hasText: "关闭搜索" }).waitFor();
  assert.equal(core.s.prefs()["search.provider"], "off");
  await searchService.click();
  await page.getByRole("option", { name: "自动选择" }).click();
  await searchService.filter({ hasText: "自动选择" }).waitFor();
  const searchKey = page.getByLabel("Tavily 密钥");
  await searchKey.fill("search-test");
  await searchKey.press("Enter");
  await page.getByText("已保存在本机", { exact: true }).waitFor();
  assert.equal(await searchKey.inputValue(), "");
  await page.getByRole("switch", { name: "读取网页" }).click();
  await page
    .getByRole("switch", { name: "读取网页", checked: false })
    .waitFor();
  await page.getByRole("switch", { name: "读取网页" }).click();
  await page.getByRole("switch", { name: "读取网页", checked: true }).waitFor();
  await page
    .locator("[data-sonner-toast]")
    .first()
    .waitFor({ state: "hidden" });
  await page.mouse.move(0, 0);
  await checkDropdowns();
  await capture("suo-web-settings");
  const routing = page.getByRole("combobox", { name: / 网络搜索$/ });
  await routing.click();
  await page.getByRole("option", { name: "使用梭" }).click();
  await routing.filter({ hasText: "使用梭" }).waitFor();
  assert.equal(
    core.s.prefs()[`web.${core.runtime.installed()[0]}.search`],
    "suo",
  );
  await page.setViewportSize({ width: 320, height: 540 });
  await checkPageScroll("联网");
  await checkDropdowns();
  await page.setViewportSize({ width: 1366, height: 900 });
  await button("应用连接").click();
  await button("添加应用").click();
  await page.getByLabel("应用连接地址").waitFor();
  await button("取消").click();
  await button("返回聊天").click();
  await button("打开技能").click();
  await button("回聊天教梭新技能").waitFor();
  await button("返回聊天").click();
  await button("打开设置").click();
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "模型服务" })
    .click();
  await button("OpenCode Go").waitFor();
  await page.mouse.move(0, 0);
  await capture("suo-services");
  await page.setViewportSize({ width: 320, height: 400 });
  await checkPageScroll("服务列表");
  const list = page.locator(".page-scroll");
  const previousPosition = await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  assert.ok(previousPosition > 0);
  await button("Groq").click();
  await page.getByRole("heading", { name: "Groq" }).waitFor();
  assert.equal(await list.evaluate((el) => el.scrollTop), 0);
  await button("返回模型服务").click();
  await button("Groq").waitFor();
  assert.ok(
    Math.abs((await list.evaluate((el) => el.scrollTop)) - previousPosition) <=
      1,
    "返回模型服务时恢复列表滚动位置",
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  await button("OpenCode Go").click();
  await page.getByText(/使用 OpenCode Go 订阅/).waitFor();
  await capture("suo-providers");
  await checkDropdowns();
  await page.getByLabel("API Key", { exact: true }).fill("local-go-fixture");
  await button("仅保存").click();
  await button("OpenCode Go").click();
  await page.getByText(/密钥已保存在本机/).waitFor();
  await page.reload();
  await page.getByText(/密钥已保存在本机/).waitFor();
  assert.equal(
    await page.getByLabel("API Key", { exact: true }).inputValue(),
    "",
  );
  assert.doesNotMatch(await page.content(), /local-go-fixture/);
  assert.equal(core.runtime.key("opencode-go"), "local-go-fixture");
  await capture("suo-key-saved");
  await button("移除密钥").click();
  await button("移除").click();
  await button("DeepSeek").click();
  assert.notEqual(core.runtime.key("opencode-go"), "local-go-fixture");
  await page.getByText(/直连 DeepSeek/).waitFor();
  await page.goBack();
  await button("自定义服务").click();
  await page.getByRole("combobox", { name: "接口协议" }).click();
  await page.getByRole("option", { name: "OpenAI Responses" }).click();
  await page.getByRole("switch", { name: "支持调整推理强度" }).click();
  await page.getByLabel("服务名称").fill("测试网关");
  await page.getByLabel("API 地址").fill("https://example.invalid/v1");
  await page
    .getByLabel("模型 ID 列表")
    .fill("very-long-model-name/".repeat(4) + "model\ndemo");
  await page.setViewportSize({ width: 320, height: 720 });
  await checkDropdowns();
  await checkPageScroll("自定义模型服务");
  await page.getByRole("combobox", { name: "使用的模型" }).click();
  await page.getByRole("listbox").waitFor();
  assert.ok(
    await page
      .getByRole("listbox")
      .evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth &&
          element.getBoundingClientRect().right <= innerWidth,
      ),
  );
  await page.getByRole("option", { name: "demo", exact: true }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.locator("[name=key]").fill("fixture-custom");
  await button("仅保存").click();
  await page
    .locator(".provider-list button")
    .filter({ hasText: "测试网关" })
    .waitFor();
  await button("测试网关").click();
  await page.getByText(/密钥已保存在本机/).waitFor();
  await page.getByLabel("API 地址").fill("https://other.invalid/v1");
  await page.getByText(/保存新地址会移除旧密钥/).waitFor();
  await page.getByLabel("API 地址").fill("https://example.invalid/v1/");
  await page.getByText(/密钥已保存在本机/).waitFor();
  await page
    .getByRole("combobox", { name: "接口协议" })
    .filter({ hasText: "OpenAI Responses" })
    .waitFor();
  assert.equal(
    await page.getByRole("switch", { name: "支持调整推理强度" }).isChecked(),
    true,
  );
  await page.getByRole("combobox", { name: "使用的模型" }).click();
  await page.getByRole("option", { name: "demo", exact: true }).click();
  const branchId = await page.evaluate(() => sessionStorage.getItem("suo:lastChat")!);
  const mainBackend = core.s.need("main").backend;
  await button("保存并使用").click();
  await button("确认使用").click();
  await page.getByText("已切换模型").waitFor();
  assert.match(core.s.need(branchId).backend, /^pi\/custom_.*\/demo$/);
  assert.equal(core.s.need("main").backend, mainBackend);
  await page
    .locator(".provider-list button")
    .filter({ hasText: "OpenAI" })
    .click();
  await page.getByRole("combobox", { name: "使用的模型" }).click();
  await page.getByPlaceholder("搜索模型").fill("gpt-4.1");
  await page.getByRole("option", { name: "gpt-4.1", exact: true }).click();
  await button("保存并使用").click();
  await button("确认使用").click();
  await button("OpenAI").waitFor();
  assert.equal(core.s.need(branchId).backend, "pi/openai/gpt-4.1");
  await button("返回聊天").click();
  assert.deepEqual(errors, []);
  console.log("Web flows passed");
  await page.locator("input[type=file]").setInputFiles(
    ["a", "b"].map((name) => ({
      name: name + ".csv",
      mimeType: "text/csv",
      buffer: Buffer.from("name,total\n" + name + ",100"),
    })),
  );
  await page.locator(".composer").getByText("b.csv").waitFor();
  await message.fill("合并报价");
  await button("打开日程").click();
  await button("切换页面").click();
  await page.getByRole("menuitem", { name: "文件" }).click();
  await page.getByRole("heading", { name: "文件" }).waitFor();
  await button("返回聊天").click();
  assert.equal(await message.inputValue(), "合并报价");
  await page.locator(".composer").getByText("b.csv").waitFor();
  await button("发送").click();
  const download = page.waitForEvent("download");
  await page.locator(".log").getByText("汇总.csv", { exact: true }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "汇总.csv");
  assert.equal(await file.failure(), null);
  await button("打开日程").click();
  await button("下个月").click();
  const day = (date: number) =>
    page.getByRole("gridcell", { name: new RegExp(`月${date}日`) });
  const first = page.getByRole("gridcell", { name: /月1日/ }).first();
  await first.click();
  const initialTime = await page.getByLabel("提醒时间").inputValue();
  await first.press("ArrowLeft");
  assert.equal(await page.getByLabel("提醒时间").inputValue(), initialTime);
  await page.keyboard.press("ArrowRight");
  await day(12).click();
  assert.match(await page.getByLabel("提醒时间").inputValue(), /-12T09:00$/);
  await day(12).press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.match(await page.getByLabel("提醒时间").inputValue(), /-13T09:00$/);
  await page.getByPlaceholder("添加日程").fill("方案评审");
  await button("添加").click();
  await page
    .getByRole("grid")
    .getByText(/方案评审/)
    .waitFor();
  await page.mouse.move(0, 0);
  const month = (await page.getByLabel("提醒时间").inputValue()).slice(0, 7);
  const samples = [
    ["04T10:00", "项目周会"],
    ["07T14:30", "客户回访"],
    ["15T15:00", "整理报价"],
    ["21T16:00", "提交月报"],
    ["25T10:30", "签订合同"],
  ].map(([date, title]) => core.schedule("main", title, month + "-" + date));
  await page
    .getByRole("grid")
    .getByText(/签订合同/)
    .waitFor();
  await page
    .locator("[data-sonner-toast]")
    .first()
    .waitFor({ state: "hidden" });
  await capture("suo-calendar");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("suo-calendar-mobile");
  assert.ok(
    await page
      .locator(".page-scroll")
      .evaluate((el) => el.scrollWidth === el.clientWidth),
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  for (const sample of samples) core.s.del(sample.id);
  await page
    .getByRole("grid")
    .getByText(/签订合同/)
    .waitFor({ state: "detached" });
  await button("今天").click();
  await button("查看全部").click();
  await page.getByRole("radio", { name: "周视图" }).click();
  await page.locator("[data-suo-slot=week]").waitFor();
  await button("记录结果").click();
  await page.getByRole("textbox", { name: "本次结果" }).fill("评审完成");
  await button("保存").click();
  await page.getByText("本次结果 · 评审完成", { exact: true }).waitFor();
  await button("删除日程").click();
  await page.getByRole("tab", { name: "最近删除" }).click();
  await button("恢复日程").click();
  await page.getByRole("tab", { name: "待提醒" }).click();
  await page.getByText("本次结果 · 评审完成", { exact: true }).waitFor();
  await button("删除日程").click();
  await page
    .locator(".page-content")
    .getByText("这段时间没有待提醒的日程")
    .waitFor();
  await button("返回聊天").click();
  const consent = core.approval("main", "mcp", "本地测试", { name: "fixture" });
  await page.getByText(/项操作等待/).click();
  await button("拒绝").click();
  await button("拒绝").waitFor({ state: "hidden" });
  assert.equal(core.s.need(consent.id).status, "denied");
  await button("返回聊天").click();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === "dark",
  );
  await page.waitForTimeout(300);
  await capture("suo-dark");
  await page.goto(url + "/chats/missing");
  await page.getByText("此聊天已不可用").waitFor();
  assert.equal(await message.count(), 0);
  await button("返回主对话").click();
  await message.waitFor();
  await message.fill("重载后保留");
  await page.reload();
  await message.waitFor();
  assert.equal(await message.inputValue(), "重载后保留");
  assert.deepEqual(errors, []);
  console.log(
    "File transfer, scheduling, approvals, dark theme and recovery passed",
  );
  {
    const directory = join(root, "project");
    mkdirSync(directory);
    await button("打开设置").click();
    await button("项目").click();
    const currentProject = page.getByRole("region", { name: "默认项目" });
    await currentProject.getByText(workspace, { exact: true }).waitFor();
    assert.equal(await quota.inputValue(), "64");
    await button("添加项目").click();
    await page.getByPlaceholder("项目名称").fill("读书笔记");
    await button("添加").click();
    await page.getByText("未关联目录", { exact: true }).waitFor();
    await button("关联目录").click();
    await page.getByRole("textbox", { name: "绑定项目目录" }).fill(directory);
    await button("绑定").click();
    await button("解除绑定").waitFor();
    await capture("suo-projects");
    assert.equal(
      core.s.all("project").find((p) => p.title === "读书笔记")?.directory,
      directory,
    );
    await page
      .getByRole("region", { name: "读书笔记" })
      .getByRole("button", { name: "在此新建聊天" })
      .click();
    await button("选择项目 · 读书笔记").waitFor();
    await message.fill("整理读书笔记");
    await message.press("Enter");
    await button("聊天项目 · 读书笔记").waitFor();
    await button("打开任务").click();
    await page.getByPlaceholder("添加任务").fill("核对工作区资料");
    await button("交给助手处理").click();
    await page.getByRole("checkbox", { name: "允许联网查阅资料" }).click();
    await page.getByLabel("项目目录权限").selectOption("read");
    await button("添加").click();
    await page.getByText("核对工作区资料", { exact: true }).waitFor();
    const assigned = core.s
      .all("task")
      .find((task) => task.title === "核对工作区资料")!;
    assert.deepEqual(assigned.access, { web: true, workspace: "read" });
    assert.equal(assigned.status, "pending_dispatch");
    await page
      .locator("section")
      .filter({ hasText: "核对工作区资料" })
      .getByRole("button", { name: "任务详情" })
      .click();
    await page.getByText("联网查阅 · 允许").waitFor();
    await page.getByText("读书笔记 · 只读").waitFor();
    await button("返回聊天").click();
    await message.fill("/advanced");
    await message.press("Enter");
    await page.getByRole("tab", { name: "技能" }).click();
    await button("新建技能").click();
    const { title, ...definition } = personalSkill;
    await page.getByPlaceholder("名称").fill(title);
    const editor = page.locator('textarea[name="source"]');
    assert.deepEqual(JSON.parse(await editor.inputValue()), {
      description: "",
    });
    await editor.fill(JSON.stringify(definition));
    await button("保存").click();
    await button("审阅并授权运行").click();
    await button("仅授权此版本").click();
    await button("自测").click();
    await button("启用").click();
    await button("停用").waitFor();
    await button("返回聊天").click();
    await button("打开技能").click();
    await button("停用").click();
    await button("启用").click();
    await button("停用").waitFor();
    await page.getByText("试运行（可选）").click();
    await page.getByLabel("title", { exact: true }).fill(" 周末读书 ");
    await button("试运行").click();
    await page.getByText("周末读书", { exact: true }).waitFor();
    assert.doesNotMatch(
      await page.locator(".page-content").innerText(),
      /JSON|program\.mjs|sandbox|sha256/,
    );

    await button("停用").waitFor();
    const prior = core.s.all("skill").find((row) => row.title === title)!;
    const revision = core.skills.learn(
      core.conversations.new({}).id,
      personalSkill,
      prior.id,
    );
    const version = page.getByRole("combobox", { name: "技能版本" });
    await version.click();
    await page
      .getByRole("option", { name: new RegExp("版本 " + revision.version) })
      .click();
    await button("审阅并授权运行").waitFor();
    assert.equal(await page.locator(".skill-code").count(), 0);
    await button("审阅并授权运行").click();
    await button("测试").click();
    const testEditor = page.getByRole("textbox", { name: "测试代码" });
    assert.equal(await testEditor.innerText(), personalSkill.test);
    const samples = ["export", "main", "'./program.mjs'", "data"];
    const dark = await checkCodeColors(testEditor, ...samples);
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("html[data-theme=light]").waitFor();
    const light = await checkCodeColors(testEditor, ...samples);
    assert.notDeepEqual(light, dark);
    assert.equal(await testEditor.innerText(), personalSkill.test);
    await testEditor.press("Control+a");
    await page.keyboard.insertText("export function helper(){}");
    await button("保存并授权新版本").click();
    await page
      .getByRole("alert")
      .filter({ hasText: /test.mjs:1:1/ })
      .waitFor();
    assert.match(await testEditor.innerText(), /helper/);
    assert.equal(
      core.s.all("skill").filter((row) => row.skillId === prior.skillId).length,
      2,
    );
    await button("还原").click();
    await button("仅授权此版本").click();
    await button("撤销授权").click();
    await button("审阅并授权运行").waitFor();
    await button("删除技能").click();
    await button("取消").click();
    await button("删除技能").click();
    await button("确认删除").click();
    await page.getByText("还没有技能").waitFor();
    assert.equal(core.s.get(prior.id), undefined);
    assert.equal(core.s.get(revision.id), undefined);
    assert.deepEqual(errors, []);
    console.log("Project permissions and personal skill verification passed");
  }
}
