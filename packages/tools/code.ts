import { Worker } from "node:worker_threads";
import { ensure, Problem } from "../storage/index.ts";
import type { Tools } from "./index.ts";

export class CodeMode {
  private state = "{}";
  private busy = false;
  async run(code: string, tools: Tools, signal: AbortSignal) {
    ensure(!this.busy, "请依次运行程序");
    const names = () =>
      Object.keys(tools).filter((name) => name !== "code_mode");
    const worker = new Worker(
      new URL("../../apps/code-runner/index.mjs", import.meta.url),
      {
        execArgv: [],
        env: {},
        workerData: { code, names: names(), state: this.state },
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 12,
          stackSizeMb: 4,
        },
      },
    );
    this.busy = true;
    const controller = new AbortController();
    const deadline = AbortSignal.any([
      signal,
      controller.signal,
      AbortSignal.timeout(180000),
    ]);
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    deadline.addEventListener("abort", () => reject(deadline.reason), {
      once: true,
    });
    worker.once("error", (err) =>
      reject(new Problem("代码执行失败：" + err.message.slice(0, 1000))),
    );
    worker.once("exit", () => reject(new Problem("代码执行意外中止")));
    worker.on("message", async ({ id, name, json }) => {
      if (deadline.aborted) return;
      try {
        if (id === undefined) {
          const { state, result } = JSON.parse(json);
          const saved = JSON.stringify(state);
          ensure(Buffer.byteLength(saved) <= 256000, "程序状态超过 256 KB");
          this.state = saved;
          resolve(result);
          return;
        }
        ensure(
          typeof name === "string" && names().includes(name),
          "程序无权调用此工具",
          403,
        );
        const data = await tools[name].call(JSON.parse(json), deadline);
        const reply = JSON.stringify({
          data,
          ...(name === "workspace_request" ? { names: names() } : {}),
        });
        ensure(Buffer.byteLength(reply) <= 512000, "工具返回结果过大");
        worker.postMessage({ id, json: reply });
      } catch (error) {
        if (id === undefined) return reject(error);
        const message = error instanceof Error ? error.message : "工具调用失败";
        worker.postMessage({
          id,
          json: JSON.stringify({ error: message.slice(0, 1000) }),
        });
      }
    });
    try {
      return await promise;
    } finally {
      controller.abort();
      await worker.terminate();
      this.busy = false;
    }
  }
}
