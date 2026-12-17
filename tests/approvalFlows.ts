import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testModel } from "./assistant.ts";
import type { BrowserFixture } from "./browser.ts";

export async function approvalFlows({
  page,
  message,
  button,
  core,
  url,
  root,
  capture,
  errors,
}: BrowserFixture) {
  const directory = join(root, "示例项目");
  mkdirSync(directory);
  writeFileSync(join(directory, "prompt.ts"), "请列出资料来源");
  const chat = core.chats.new({ title: "检查项目文案", backend: testModel });
  const run = core.runtime.run;
  core.runtime.run = async ({ tools, input }) => {
    await tools.workspace_request.call({
      directory: input.includes("指定") ? undefined : directory,
      reason: "查找项目里的提示词",
    });
    return `${input}的结果为${(await tools.read.call({ path: "prompt.ts" })).text}`;
  };
  try {
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(url + "/?chat=" + chat.id);
    const send = async (prompt: string) => {
      await message.fill(prompt);
      await message.press("Enter");
      await button("仅本次允许").waitFor();
      await page.getByText("查找项目里的提示词", { exact: true }).waitFor();
    };
    await send("检查项目");
    await page.getByText(directory, { exact: true }).waitFor();
    await capture("suo-approval");
    await button("仅本次允许").click();
    await page.getByText("检查项目的结果为请列出资料来源").waitFor();
    assert.ok(!core.s.need(chat.id).projectId);
    await page.setViewportSize({ width: 390, height: 844 });
    await send("检查指定目录");
    assert.ok(await button("允许并绑定项目").isDisabled());
    await page.getByRole("textbox", { name: "项目目录" }).fill(directory);
    await capture("suo-approval-mobile");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
      0,
    );
    await button("允许并绑定项目").click();
    await page.getByText("检查指定目录的结果为请列出资料来源").waitFor();
    assert.equal(
      core.s.need(core.s.need(chat.id).projectId).directory,
      directory,
    );
    core.runtime.run = async ({ tools, input }) => {
      const command =
        input === "清理文件"
          ? "rm report.txt"
          : input === "写报告"
            ? "echo ready > report.txt"
            : "cat prompt.ts";
      const first = await tools.bash.call({ command });
      const second = await tools.bash.call({ command: "pwd" });
      assert.equal(second.output.trim(), directory);
      return `${input}完成 ${first.output}`;
    };
    const ask = async (text: string) => {
      await message.fill(text);
      await message.press("Enter");
    };
    await button("权限模式").filter({ hasText: "Auto" }).waitFor();
    await ask("写报告");
    await page.getByText("写报告完成", { exact: true }).waitFor();
    await ask("清理文件");
    await page.getByText("rm report.txt", { exact: true }).waitFor();
    await button("批准一次").waitFor();
    await capture("suo-shell-approval-mobile");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
      0,
    );
    await page.setViewportSize({ width: 1280, height: 850 });
    await capture("suo-shell-approval");
    await button("批准一次").click();
    await page.getByText("清理文件完成", { exact: true }).waitFor();
    const setPermission = async (name: string) => {
      await button("权限模式").click();
      const option = page.getByRole("menuitemradio", { name, exact: true });
      await option.waitFor();
      if (name === "Full Access") await capture("suo-permissions");
      await option.click();
      await button("确认切换").click();
      await button("权限模式").filter({ hasText: name }).waitFor();
    };
    await ask("自动查看");
    await page.getByText("自动查看完成 请列出资料来源").waitFor();
    await setPermission("Full Access");
    await page.reload();
    await button("权限模式").filter({ hasText: "Full Access" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    core.runtime.run = run;
  }
}
