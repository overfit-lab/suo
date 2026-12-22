import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectId } from "../packages/contracts/project.ts";
import { testModel } from "./assistant.ts";
import type { BrowserFixture } from "./browser.ts";
export async function projectFlows({
  root,
  core,
  page,
  message,
  url,
  button,
  capture,
  errors,
}: BrowserFixture) {
  const directory = join(root, "writing");
  mkdirSync(directory);
  writeFileSync(join(directory, "title.txt"), "本月书单");
  const run = core.runtime.run;
  core.s.patch("main", { backend: testModel });
  core.runtime.run = async ({ context }) =>
    `正在使用${context.workspace?.title}`;
  try {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(url + "/");
    const count = core.s.all("conversation").length;
    const select = (name: string) =>
      page.getByRole("menuitem", { name }).click();
    await button("本次消息的项目 · 默认项目").click();
    await select("添加项目");
    await page.getByLabel("项目名称").fill("写作");
    await page.getByLabel("本机目录", { exact: true }).fill(directory);
    await button("创建项目").click();
    await button("解除绑定").waitFor();
    await capture("suo-projects");
    const project = core.s
      .all("project")
      .find((p) => p.directory === directory)!;
    await button("返回聊天").click();
    await button("本次消息的项目 · 默认项目").click();
    await capture("suo-project-picker");
    await select("写作");
    await button("本次消息的项目 · 写作").waitFor();
    await capture("suo-project-main");
    await message.fill("读取书单");
    await message.press("Enter");
    await page.getByText("正在使用写作", { exact: true }).waitFor();
    assert.equal(core.s.need("main").projectId, defaultProjectId);
    await button("本次消息的项目 · 写作").click();
    await select("默认项目");
    await message.fill("切换回默认项目");
    await message.press("Enter");
    await page.getByText("正在使用默认项目", { exact: true }).waitFor();
    await button("另开聊天").click();
    await button("选择项目 · 默认项目").click();
    await select("写作");
    await button("工作方式 · 共享目录").click();
    await page.getByRole("menuitemradio", { name: /隔离副本/ }).click();
    await button("工作方式 · 隔离副本").waitFor();
    await capture("suo-project-draft");
    await page.setViewportSize({ width: 320, height: 720 });
    await capture("suo-project-draft-mobile");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
      0,
    );
    await page.setViewportSize({ width: 1366, height: 900 });
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles({
        name: "资料.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("测试"),
      });
    await page.getByText("资料.txt", { exact: true }).first().waitFor();
    assert.equal(core.s.all("conversation").length, count);
    await message.fill("请在副本中整理");
    await message.press("Enter");
    await button("聊天项目 · 写作").waitFor();
    const id = new URL(page.url()).pathname.replace(/^\/chats\//, "");
    const chat = core.s.need(id);
    assert.equal(chat.projectId, project.id);
    assert.notEqual(chat.copy.directory, directory);
    assert.equal(core.s.messages(id)[0].meta.files.length, 1);
    assert.equal(core.s.all("conversation").length, count + 1);
    await capture("suo-project-fixed");
    await button("按项目筛选").click();
    await page
      .getByRole("menuitemradio", { name: "写作", exact: true })
      .click();
    const sidebar = page.getByRole("complementary", { name: "聊天列表" });
    assert.equal(await sidebar.getByText("主对话", { exact: true }).count(), 0);
    await button("聊天项目 · 写作").click();
    await select("默认项目");
    await button("选择项目 · 默认项目").waitFor();
    assert.equal(core.s.need(id).projectId, project.id);
    assert.equal(core.s.all("conversation").length, count + 1);
    await page.goto(url + "/");
    await page.setViewportSize({ width: 320, height: 720 });
    await button("本次消息的项目 · 默认项目").waitFor();
    await capture("suo-project-main-mobile");
    assert.deepEqual(errors, []);
    console.log(
      "Project switching, draft, attachment, isolation and fixed chat passed",
    );
  } finally {
    core.runtime.run = run;
  }
}
