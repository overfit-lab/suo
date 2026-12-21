import { projectFlows } from "./projectFlows.ts";
import { uiAgentFlows } from "./uiAgentFlows.ts";
import { managementFlows } from "./managementFlows.ts";
import { approvalFlows } from "./approvalFlows.ts";
import { chatFlows, receiptFlow } from "./chatFlows.ts";
import { workspaceFlows } from "./workspaceFlows.ts";
import { treeFlows } from "./treeFlows.ts";
import { chromium } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "../apps/server/app.ts";
import { installAssistant } from "./assistant.ts";
const root = mkdtempSync(join(tmpdir(), "suo-web-"));
const home = join(root, "data");
process.env.SUO_ACP_ADAPTERS = JSON.stringify({
  fixture: [process.execPath, join(process.cwd(), "tests/acp.mjs")],
});
const { app, core } = await createServer(home);
const url = await app.listen({ port: 0, host: "127.0.0.1" });
core.runtime.url = url + "/api/v1";
installAssistant(core);
core.start();
const browser = await chromium.launch();
const errors: string[] = [];
const context = await browser.newContext({
  viewport: { width: 1366, height: 900 },
});
const page = await context.newPage();
page.setDefaultTimeout(7000);
page.on("pageerror", (error) => {
  errors.push(error.message);
  console.error(error.message);
});
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const message = page.getByRole("textbox", { name: "消息" });
async function assistantSettings() {
  await button("打开设置").click();
  await button("助手").click();
}
async function switchAssistant(name: RegExp) {
  await assistantSettings();
  const current = page.getByRole("combobox", { name: "默认助手" });
  await current.click();
  await page.getByRole("option", { name }).click();
  await button("确认切换").click();
  await current.filter({ hasText: name }).waitFor();
  await button("返回聊天").click();
}
async function checkDropdowns() {
  const results = await page
    .locator(
      '[data-suo-slot="native-select-icon"]:visible,[data-suo-slot="select-trigger"]>svg:visible,.search-choice>svg:visible',
    )
    .evaluateAll((arrows) =>
      arrows.map((arrow) => {
        const parent = arrow.parentElement!;
        const control = parent.querySelector("select") || parent;
        const bounds = control.getBoundingClientRect();
        const icon = arrow.getBoundingClientRect();
        return {
          inset: bounds.right - icon.right,
          offset: Math.abs(
            (bounds.top + bounds.bottom - icon.top - icon.bottom) / 2,
          ),
          width: icon.width,
          visible: bounds.right <= innerWidth && bounds.left >= 0,
        };
      }),
    );
  assert.ok(results.length > 0);
  for (const metric of results)
    assert.ok(
      metric.inset >= 8 &&
        metric.inset <= 16 &&
        metric.offset <= 1 &&
        metric.width === 16 &&
        metric.visible,
      JSON.stringify(metric),
    );
}
async function capture(name: string) {
  if (process.env.SUO_SCREENSHOTS)
    await page.screenshot({
      animations: "disabled",
      path: join(process.env.SUO_SCREENSHOTS, name + ".png"),
    });
}
async function checkPageScroll(title: string) {
  const state = await page
    .locator('.page-scroll, [role="region"][aria-label="行为树"]')
    .evaluate((view) => {
      const toolbar = document.querySelector(".topbar")!;
      const start = toolbar.getBoundingClientRect();
      view.scrollTop = view.scrollHeight;
      const bottom = view.getBoundingClientRect().bottom;
      const remaining = view.scrollHeight - view.scrollTop - view.clientHeight;
      const contentBottom = (
        view.querySelector(".page-content") ??
        view.querySelector('[aria-label="行为树画布"]')!
      ).getBoundingClientRect().bottom;
      const state = {
        pageWidth: view.scrollWidth - view.clientWidth,
        toolbarWidth: toolbar.scrollWidth - toolbar.clientWidth,
        shellWidth: document.documentElement.scrollWidth - innerWidth,
        shellHeight: document.documentElement.scrollHeight - innerHeight,
        toolbarMoved: start.top !== toolbar.getBoundingClientRect().top,
        gap: view.getBoundingClientRect().top - start.bottom,
        bottom,
        remaining,
        contentBottom,
        height: innerHeight,
      };
      view.scrollTop = 0;
      return state;
    });
  assert.ok(
    state.pageWidth === 0 &&
      state.toolbarWidth === 0 &&
      state.shellWidth === 0 &&
      state.shellHeight === 0 &&
      !state.toolbarMoved &&
      state.gap >= 0 &&
      state.remaining <= 1 &&
      state.bottom <= state.height + 1 &&
      state.contentBottom <= state.bottom + 1,
    `${title} ${JSON.stringify(state)}`,
  );
}
const browserFixture = {
  page,
  message,
  button,
  core,
  url,
  home,
  errors,
  root,
  context,
  assistantSettings,
  switchAssistant,
  capture,
  checkDropdowns,
  checkPageScroll,
};
export type BrowserFixture = typeof browserFixture;
try {
  await uiAgentFlows(browserFixture);
  await treeFlows(browserFixture);
  await workspaceFlows(browserFixture);
  await chatFlows(browserFixture);
  await approvalFlows(browserFixture);
  await receiptFlow(browserFixture);
  await managementFlows(browserFixture);
  await projectFlows(browserFixture);
} catch (error) {
  await capture("suo-error");
  console.error((await page.locator("body").innerText()).slice(-750));
  throw error;
} finally {
  await browser.close();
  await app.close();
  rmSync(root, { recursive: true, force: true });
}
