import assert from "node:assert/strict";
import { createServer } from "vite";
import type { BrowserFixture } from "./browser.ts";

export async function uiAgentFlows({
  page,
  url,
  button,
  message,
}: BrowserFixture) {
  // Load the agent in the same module graph as the controls, only in this test.
  const server = await createServer({
    root: "apps/web",
    cacheDir: "../../node_modules/.vite-ui-test",
    optimizeDeps: { include: ["@ui-sdk/react/agent"] },
    server: { host: "127.0.0.1", port: 0, proxy: { "/api": url } },
    plugins: [
      {
        name: "ui-agent-test",
        enforce: "pre",
        transform(code, id) {
          if (id.endsWith("/src/main.tsx"))
            return `${code}\nexport {createAgent} from "@ui-sdk/react/agent"`;
        },
      },
    ],
  });
  try {
    await server.listen();
    await page.goto(server.resolvedUrls!.local[0], { waitUntil: "commit" });
    await button("探索行为树").waitFor({ timeout: 30000 });
    const agent = await page.evaluateHandle(async (entry) => {
      const sdk: typeof import("@ui-sdk/react/agent") = await import(entry);
      return sdk.createAgent();
    }, "/src/main.tsx");
    async function controls(...expected: string[]) {
      const items = await agent.evaluate((agent) =>
        agent
          .snapshot()
          .filter(
            (item) =>
              !item.offPage &&
              item.component !== "more" &&
              item.component !== "closed",
          ),
      );
      for (const item of items)
        assert.ok(item.label, `Missing label for ${item.component}`);
      for (const label of expected)
        assert.ok(
          items.some((item) => item.label === label),
          label,
        );
    }
    async function act(ref: string, value?: string) {
      const result = await agent.evaluate(
        (agent, { ref, value }) =>
          agent.act({
            steps: [
              value === undefined
                ? { ref, action: "press" }
                : { ref, action: "setValue", args: [value] },
            ],
          }),
        { ref, value },
      );
      assert.ok(result.ok, result.error?.message);
    }
    await controls("消息", "展开侧栏", "探索行为树", "发送");
    await act("消息", "保留这份草稿");
    assert.equal(await message.inputValue(), "保留这份草稿");
    await act("消息", "");
    await act("展开侧栏");
    await controls("筛选聊天", "收起侧栏");
    await act("筛选聊天", "主对话");
    await act("搜索历史消息");
    await act("收起侧栏");
    const field = page.getByRole("textbox", { name: "搜索聊天和历史消息" });
    assert.equal(await field.inputValue(), "主对话");
    await controls("清空搜索");
    await act("清空搜索");
    assert.equal(await field.inputValue(), "");
    await act("打开日程");
    await button("下个月").waitFor();
    await controls("日程名称", "提醒时间", "今天");
    await act("打开设置");
    await page.getByRole("radio", { name: "深色" }).waitFor();
    await controls("查找设置分类", "外观", "你的称呼");
    await act("打开行为树");
    await page.getByRole("searchbox", { name: "搜索行为树节点" }).waitFor();
    await act("搜索行为树节点", "交给主助手");
    await act("下一个匹配节点");
    await page
      .getByRole("heading", { name: "交给主助手", exact: true })
      .waitFor();
    await controls("前往事件调度", "交给主助手");
    console.log("UI agent navigation, input and accessible labels passed");
  } finally {
    await page.goto("about:blank");
    await server.close();
  }
}
