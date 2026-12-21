import { defaultProjectId } from "../packages/contracts/project.ts";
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
  core.runtime.run = async ({ tools, input, context }) => {
    if (context.reports) return context.reports[0].result;
    if (tools.task_create) {
      if (input === "还在吗") return "可以继续聊天";
      await tools.task_create.call({
        title: input,
        directory: input.includes("指定") ? null : directory,
        goal: "查找项目里的提示词",
        access: { workspace: "read" },
      });
      return "已交办";
    }
    const summary = `${context.title}的结果为${(await tools.read.call({ path: "prompt.ts" })).text}`;
    await tools.result_submit.call({ summary });
    return summary;
  };
  try {
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(url + "/chats/" + chat.id);
    const send = async (prompt: string) => {
      await message.fill(prompt);
      await message.press("Enter");
      await button("仅本次允许").waitFor();
      await page.getByText("查找项目里的提示词", { exact: true }).waitFor();
    };
    await send("检查项目");
    await page.getByText(directory, { exact: true }).waitFor();
    await capture("suo-approval");
    await message.fill("还在吗");
    await message.press("Enter");
    await page.getByText("可以继续聊天", { exact: true }).waitFor();
    await button("仅本次允许").click();
    await page
      .getByText("检查项目的结果为请列出资料来源", { exact: true })
      .waitFor();
    assert.equal(core.s.need(chat.id).projectId, defaultProjectId);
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
    await page
      .getByText("检查指定目录的结果为请列出资料来源", { exact: true })
      .waitFor();
    assert.equal(
      core.s.all("project").find((p) => p.directory === directory)?.directory,
      directory,
    );
    const project = core.s
      .all("project")
      .find((p) => p.directory === directory)!;
    assert.equal(core.s.need(chat.id).projectId, defaultProjectId);
    const current = core.chats.new({ work_in: project.id, backend: testModel });
    await page.goto(url + "/chats/" + current.id);
    core.runtime.run = async ({ tools, input, context }) => {
      if (context.reports) return context.reports[0].result;
      if (tools.task_create) {
        await tools.task_create.call({
          title: input,
          goal: input,
          access: { workspace: "shell" },
        });
        return "已交办";
      }
      const command =
        input === "清理文件"
          ? "rm report.txt"
          : input === "写报告"
            ? "echo ready > report.txt"
            : "cat prompt.ts";
      const first = await tools.bash.call({ command });
      const second = await tools.bash.call({ command: "pwd" });
      assert.equal(second.output.trim(), directory);
      const summary = `${input}完成 ${first.output}`;
      await tools.result_submit.call({ summary });
      return summary;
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
    await page
      .getByText("自动查看完成 请列出资料来源", { exact: true })
      .waitFor();
    await setPermission("Full Access");
    await page.reload();
    await button("权限模式").filter({ hasText: "Full Access" }).waitFor();

    await button("打开设置").click();
    await button("项目").click();
    await page
      .getByRole("region", { name: project.title, exact: true })
      .getByRole("button", { name: "在此新建聊天" })
      .click();
    core.runtime.run = async () => "已就绪";
    await button("选择项目 · " + project.title).waitFor();
    await ask("新聊天");
    await page.waitForURL(
      (location) =>
        location.pathname.startsWith("/chats/") &&
        location.pathname !== "/chats/new" &&
        location.pathname !== "/chats/" + current.id,
    );
    assert.equal(
      core.s.need(new URL(page.url()).pathname.replace(/^\/chats\//, ""))
        .projectId,
      project.id,
    );
    assert.deepEqual(errors, []);
  } finally {
    core.runtime.run = run;
  }
}
