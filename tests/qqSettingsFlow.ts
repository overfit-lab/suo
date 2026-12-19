import assert from "node:assert/strict";
import type { BrowserFixture } from "./browser.ts";

export async function qqSettingsFlow({
  page,
  button,
  checkPageScroll,
}: Pick<BrowserFixture, "page" | "button" | "checkPageScroll">) {
  await button("QQ 机器人").click();
  const settings = page.getByRole("region", { name: "设置", exact: true });
  const account = "A".repeat(128);
  const dialog = page.getByRole("dialog");
  await settings.getByText("我的 QQ 账号", { exact: true }).waitFor();
  assert.doesNotMatch(await settings.innerText(), /群聊|群消息/);
  await button("添加账号").click();
  await dialog.getByLabel("账号 openid").fill(account);
  await dialog.getByRole("button", { name: "添加账号" }).click();
  await settings.getByText(account, { exact: true }).waitFor();
  await page.reload();
  await settings.getByText(account, { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 680 });
  await checkPageScroll("手机 QQ 账号");
  await button(`移除账号 ${account}`).click();
  await button("取消").click();
  await button(`移除账号 ${account}`).click();
  await button("移除").click();
  await settings
    .getByText(account, { exact: true })
    .waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1366, height: 900 });
}
