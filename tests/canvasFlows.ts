import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { BrowserFixture } from "./browser.ts";

export async function canvasFlows({
  page,
  button,
  capture,
  checkDropdowns,
  core,
}: Pick<
  BrowserFixture,
  "page" | "button" | "capture" | "checkDropdowns" | "core"
>) {
  const region = page.getByRole("region", { name: "行为树", exact: true });
  const canvas = region.getByRole("group", { name: "行为树画布" });
  const node = (name: string) =>
    canvas.getByRole("button", { name, exact: true });
  const drawer = region.getByRole("complementary", { name: "节点详情" });
  const field = (name: string) => drawer.getByLabel(name, { exact: true });
  const root = node("梭");
  const dispatch = node("事件调度");
  const assistant = node("交给主助手");
  const blank = { x: 32, y: 60 };
  await root.waitFor();
  const all = region.getByRole("radio", { name: /^全部 \d+$/ });
  if (await all.isVisible()) await all.click();
  await assistant.waitFor();
  await capture("suo-root");
  const before = (await dispatch.boundingBox())!;
  await node("折叠事件调度").click();
  await assistant.waitFor({ state: "hidden" });
  const folded = (await dispatch.boundingBox())!;
  assert.ok(
    Math.abs(before.x - folded.x) < 1 && Math.abs(before.y - folded.y) < 1,
  );
  await node("展开事件调度").press("Enter");
  await assistant.waitFor();
  const bounds = (await canvas.boundingBox())!;
  const start = (await root.boundingBox())!;
  await page.mouse.move(bounds.x + blank.x, bounds.y + blank.y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + blank.x + 50, bounds.y + blank.y + 30, {
    steps: 6,
  });
  await page.mouse.up();
  const moved = (await root.boundingBox())!;
  assert.ok(
    Math.abs(moved.x - start.x - 50) < 1 &&
      Math.abs(moved.y - start.y - 30) < 1,
  );
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.mouse.wheel(0, -60);
  await page.waitForFunction(
    (width) =>
      document
        .querySelector('[aria-label="梭"][role="button"]')!
        .getBoundingClientRect().width > width,
    moved.width,
  );
  const zoomed = (await root.boundingBox())!;
  assert.ok(
    Math.abs(zoomed.x + zoomed.width / 2 - moved.x - moved.width / 2) < 1,
  );
  await button("适配").click();
  await assistant.click();
  const conditions = drawer.getByRole("region", { name: "触发条件" });
  await conditions.getByText("收到消息", { exact: true }).waitFor();
  await conditions.getByText(/前 .+ 项均未命中/).waitFor();
  const owner = drawer.getByRole("combobox", { name: "执行助手 · 交给主助手" });
  await owner.waitFor();
  for (const agent of ["fixture", ""]) {
    await owner.selectOption(agent);
    await button("确认").click();
    await page.waitForFunction(
      (expected) =>
        document.querySelector<HTMLSelectElement>(
          'select[aria-label="执行助手 · 交给主助手"]',
        )?.value === expected,
      agent,
    );
  }
  for (const checked of [true, false]) {
    await drawer.getByRole("switch", { name: "交给主助手", checked }).click();
    await drawer
      .getByRole("switch", { name: "交给主助手", checked: !checked })
      .waitFor();
  }
  await canvas.click({ position: blank });
  await drawer.waitFor({ state: "hidden" });
  const search = page.getByRole("searchbox", { name: "搜索行为树节点" });
  await search.fill("经验整理");
  await search.press("Enter");
  const threshold = field("有效对话轮数");
  const previous = await threshold.inputValue();
  for (const value of ["7", previous]) {
    await threshold.fill(value);
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/actions") &&
        response.request().postDataJSON()?.op === "tree.learning",
    );
    await drawer.getByRole("button", { name: "保存条件" }).click();
    assert.ok((await saved).ok());
    await drawer
      .getByRole("button", { name: "保存条件", disabled: false })
      .waitFor();
    assert.equal(await threshold.inputValue(), value);
    await conditions
      .getByText(`有效对话轮数 至少 ${value}`, { exact: true })
      .waitFor();
    await conditions.getByText(/已开启主动跟进/).waitFor();
    assert.equal(core.s.need("bot_tree").limits.turns, Number(value));
  }
  await search.fill("交给主助手");
  await node("私聊个人上下文").waitFor({ state: "hidden" });
  await dispatch.waitFor();
  await assistant.waitFor();
  await search.press("Enter");
  await drawer
    .getByRole("heading", { name: "交给主助手", exact: true })
    .waitFor();
  await drawer
    .getByRole("navigation", { name: "节点路径" })
    .getByRole("button", { name: "前往事件调度" })
    .click();
  await drawer
    .getByRole("heading", { name: "事件调度", exact: true })
    .waitFor();
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.ok(await drawer.isVisible());
  await search.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await search.fill("不存在的分支");
  await page.getByText("没有匹配的节点").waitFor();
  await search.clear();
  for (const label of ["自上而下", "向上生长", "力导向", "从左到右"]) {
    await region
      .getByRole("group", { name: "画布视图" })
      .getByRole("button")
      .first()
      .click();
    await page.getByRole("menuitemradio", { name: label }).click();
    await root.waitFor();
  }
  await button("收拢全部").click();
  await assistant.waitFor({ state: "hidden" });
  await button("展开全部").click();
  await root.click();
  await button("添加子节点").click();
  await field("名称").fill("仅预览");
  await node("仅预览").waitFor();
  await button("打开任务").click();
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  assert.equal(await field("名称").inputValue(), "仅预览");
  await button("取消").click();
  await node("仅预览").waitFor({ state: "hidden" });
  await button("新建规则").click();
  await field("名称").fill("报销提示");
  await field("消息包含").fill("报销发票");
  await field("提醒内容").fill("记得保留发票原件");
  await drawer
    .getByRole("group", { name: "节点概览" })
    .getByText("发送提醒", { exact: true })
    .waitFor();
  const scope = await drawer
    .getByRole("combobox", { name: "适用范围" })
    .inputValue();
  assert.equal(scope, "");
  await checkDropdowns();
  await capture("suo-new-branch");
  await button("创建节点").click();
  const saved = drawer.getByRole("switch", { name: "报销提示", checked: true });
  await saved.waitFor();
  const categoryPalette = (label: string) =>
    region
      .getByRole("group", { name: "节点类别" })
      .getByText(label, { exact: true })
      .locator("svg")
      .evaluate((symbol) => {
        const shape = getComputedStyle(symbol.firstElementChild!);
        return {
          icon: getComputedStyle(symbol).color,
          border: shape.stroke,
          background: shape.fill,
        };
      });
  const nodePalette = (node: typeof root) =>
    node.locator("svg").evaluate((symbol) => {
      const icon = getComputedStyle(symbol).stroke;
      const frame = symbol.parentElement!;
      if (frame instanceof SVGGElement) {
        const shape = getComputedStyle(frame.querySelector(".bt-core")!);
        return { icon, border: shape.stroke, background: shape.fill };
      }
      const style = getComputedStyle(frame);
      return {
        icon,
        border: style.borderColor,
        background: style.backgroundColor,
      };
    });
  const controls = await Promise.all(
    ["组合", "条件", "装饰"].map(categoryPalette),
  );
  await button("动作图例").click();
  const legend = page.getByRole("dialog", { name: "动作图例" });
  await legend.waitFor();
  const actions = Object.fromEntries(
    await Promise.all(
      (await legend.getByRole("listitem").all()).map(
        async (item) =>
          [await item.innerText(), await nodePalette(item)] as const,
      ),
    ),
  );
  assert.equal(Object.keys(actions).length, 8);
  const palettes = [...controls, ...Object.values(actions)];
  for (const key of ["icon", "border", "background"] as const) {
    assert.equal(
      new Set(palettes.map((palette) => palette[key])).size,
      palettes.length,
      key,
    );
  }
  await page.keyboard.press("Escape");
  await legend.waitFor({ state: "hidden" });
  const [branchPalette, conditionPalette] = controls;
  await capture("suo-tree");
  await button("更多工具").click();
  await page.getByRole("menuitem", { name: "分享规则" }).click();
  const content = await page
    .getByLabel("分享内容", { exact: true })
    .inputValue();
  assert.doesNotMatch(content, /conversationId|projectId|leafId/);
  await button("更多工具").click();
  await page.getByRole("menuitem", { name: "导入规则" }).click();
  await page.getByLabel("粘贴分享内容").fill(content);
  await button("预览导入").click();
  await page.getByText("已有同名节点，导入会新建一份。").waitFor();
  await button("在行为树中编辑").click();
  await field("名称").fill("导入预览");
  await node("导入预览").waitFor();
  await button("取消").click();
  await saved.waitFor();
  assert.ok(!core.s.all("rule").some((row) => row.title === "导入预览"));
  await button("添加子节点").click();
  await field("名称").fill("后续操作");
  await drawer
    .getByRole("combobox", { name: "节点类型" })
    .selectOption("nothing");
  await button("创建节点").click();
  await button("删除节点").waitFor();
  await region.getByRole("radio", { name: "列表" }).click();
  const outline = region.getByRole("region", { name: "列表大纲" });
  const row = (name: string) =>
    outline.getByRole("button", { name, exact: true });
  assert.deepEqual(await nodePalette(row("上下文装配")), branchPalette);
  assert.deepEqual(await nodePalette(row("条件判断")), conditionPalette);
  assert.deepEqual(await nodePalette(row("交给主助手")), actions.交给助手);
  assert.deepEqual(await nodePalette(row("私聊个人上下文")), actions.补充资料);
  await row("折叠上下文装配").click();
  await row("展开上下文装配").click();
  const reminders = row("发送提醒");
  assert.equal(await reminders.count(), 2);
  const customReminder = reminders.first();
  const eventReminder = reminders.last();
  await eventReminder.click();
  await conditions.getByText("事件包含提醒内容", { exact: true }).waitFor();
  await customReminder.click();
  await conditions.getByText(/消息内容 包含 报销发票/).waitFor();
  await row("下移发送提醒").waitFor();
  await outline.getByText("后续操作", { exact: true }).dragTo(customReminder);
  await row("下移后续操作").click();
  await row("下移后续操作").waitFor({ state: "hidden" });
  await capture("suo-tree-outline");
  await button("删除节点").click();
  await button("确认删除").click();
  await saved.waitFor();
  await outline.getByText("后续操作").waitFor({ state: "hidden" });
  await button("添加子节点").click();
  await drawer
    .getByRole("combobox", { name: "节点类型" })
    .selectOption("message");
  await field("消息内容").fill("发票已登记");
  await button("创建节点").click();
  await drawer
    .getByRole("heading", { name: "发送消息", exact: true })
    .waitFor();
  await row("报销提示").click();
  await saved.waitFor();
  const branch = outline.getByText("报销提示", { exact: true });
  await branch.dragTo(outline.getByText("事件调度", { exact: true }));
  await row("上移报销提示").click();
  await row("下移报销提示").click();
  await row("上移报销提示").waitFor();
  await branch.dragTo(outline.getByText("梭", { exact: true }));
  await drawer
    .getByRole("combobox", { name: "上级节点", disabled: false })
    .getByRole("option", { name: "梭", exact: true, selected: true })
    .waitFor({ state: "attached" });
  assert.equal(await row("上移报销提示").count(), 0);
  await region.getByRole("radio", { name: "画布" }).click();
  await button("仿真").click();
  assert.equal(
    await page.getByRole("combobox", { name: "仿真聊天" }).inputValue(),
    "main",
  );
  const initial = core.tree.activity.snapshot();
  await page.getByLabel("示例消息").fill("报销发票");
  await button("运行").click();
  await region
    .getByRole("complementary", { name: "仿真" })
    .getByRole("button", { name: /报销提示.*记得保留发票原件/ })
    .waitFor();
  assert.deepEqual(core.tree.activity.snapshot(), initial);
  await capture("suo-tree-simulation");
  await button("清除").click();
  await page.keyboard.press("Escape");
  await button("更多工具").click();
  await page.getByRole("menuitem", { name: "版本历史" }).click();
  const history = region.getByRole("region", { name: "版本历史" });
  await history
    .getByRole("button", { name: /报销提示/ })
    .last()
    .click();
  await history.getByText(/记得保留发票原件/).waitFor();
  await capture("suo-tree-history");
  await page.keyboard.press("Escape");
  for (const format of ["SVG", "PNG"]) {
    const pending = page.waitForEvent("download");
    await button("更多工具").click();
    await page.getByRole("menuitem", { name: `导出 ${format}` }).click();
    const download = await pending;
    const bytes = await readFile(await download.path());
    if (format === "SVG") assert.match(bytes.toString(), /报销提示/);
    else assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
  }
  for (const width of [1024, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await node("报销提示").click();
    await saved.waitFor();
    assert.ok(
      await region.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    );
    assert.ok(
      await drawer.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    );
    if (width === 390) await capture("suo-tree-mobile");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
  }
  await page.setViewportSize({ width: 1366, height: 900 });
}
