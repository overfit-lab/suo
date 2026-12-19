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
  const dispatch = node("消息分发");
  const assistant = node("交给主助手");
  const blank = { x: 32, y: 60 };
  await root.waitFor();
  await capture("suo-root");
  const before = (await dispatch.boundingBox())!;
  await node("折叠消息分发").click();
  await assistant.waitFor({ state: "hidden" });
  const folded = (await dispatch.boundingBox())!;
  assert.ok(
    Math.abs(before.x - folded.x) < 1 && Math.abs(before.y - folded.y) < 1,
  );
  await node("展开消息分发").press("Enter");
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
  const owner = drawer.getByRole("combobox", { name: "执行助手 · 交给主助手" });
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
  await search.fill("交给主助手");
  await node("个人记忆").waitFor({ state: "hidden" });
  await dispatch.waitFor();
  await assistant.waitFor();
  await search.fill("不存在的分支");
  await page.getByText("没有匹配的节点").waitFor();
  await search.clear();
  for (const label of ["向上生长", "自上而下", "从左到右", "中心辐射"]) {
    await button("布局").click();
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
  await button("新建").click();
  await field("名称").fill("报销提示");
  await field("消息包含").fill("报销发票");
  await field("提醒内容").fill("记得保留发票原件");
  const scope = await drawer
    .getByRole("combobox", { name: "适用范围" })
    .inputValue();
  assert.ok(scope);
  await checkDropdowns();
  await capture("suo-new-branch");
  await button("创建节点").click();
  const saved = drawer.getByRole("switch", { name: "报销提示", checked: true });
  await saved.waitFor();
  await capture("suo-tree");
  await button("分享").click();
  const content = await page
    .getByLabel("分享内容", { exact: true })
    .inputValue();
  assert.doesNotMatch(content, /conversationId|workspaceId|leafId/);
  await button("导入").click();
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
  await button("列表").click();
  const outline = region.getByRole("region", { name: "列表大纲" });
  const row = (name: string) =>
    outline.getByRole("button", { name, exact: true });
  await outline
    .getByText("后续操作", { exact: true })
    .dragTo(outline.getByText("发送提醒", { exact: true }).last());
  await row("下移后续操作").click();
  await row("下移后续操作").waitFor({ state: "hidden" });
  await capture("suo-tree-outline");
  await button("删除节点").click();
  await button("确认删除").click();
  await saved.waitFor();
  await outline.getByText("后续操作").waitFor({ state: "hidden" });
  const branch = outline.getByText("报销提示", { exact: true });
  await branch.dragTo(outline.getByText("消息分发", { exact: true }));
  await row("上移报销提示").click();
  await row("下移报销提示").click();
  await row("上移报销提示").waitFor();
  await branch.dragTo(outline.getByText("梭", { exact: true }));
  await drawer
    .getByRole("combobox", { name: "上级节点", disabled: false })
    .getByRole("option", { name: "梭", exact: true, selected: true })
    .waitFor({ state: "attached" });
  assert.equal(await row("上移报销提示").count(), 0);
  await region.getByRole("button", { name: "行为树", exact: true }).click();
  await button("仿真").click();
  assert.equal(
    await page.getByRole("combobox", { name: "仿真聊天" }).inputValue(),
    scope,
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
  await button("历史").click();
  const history = region.getByRole("region", { name: "版本历史" });
  await history
    .getByRole("button", { name: /报销提示/ })
    .last()
    .click();
  await history.getByText(/记得保留发票原件/).waitFor();
  await capture("suo-tree-history");
  await button("历史").click();
  for (const format of ["SVG", "PNG"]) {
    const pending = page.waitForEvent("download");
    await button(`导出 ${format}`).click();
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
