import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { ensure, Problem } from "../storage/index.ts";
import type { Tools } from "./index.ts";
import { withGuide } from "./guidance.ts";

export class CodeMode {
  private state: unknown = {};
  private busy = false;

  async run(
    code: string,
    tools: Tools,
    signal: AbortSignal,
    input?: unknown,
    timeout = 3000,
  ) {
    ensure(!this.busy, "请依次运行程序");
    const names = () =>
      Object.keys(tools).filter((name) => name !== "code_mode");
    const controller = new AbortController();
    const guides: string[] = [];
    let pending = 0;
    let remaining = timeout;
    let start = performance.now();
    const interrupt = () => controller.abort(new Problem("程序超时"));
    let timer = setTimeout(interrupt, remaining);
    const sandbox = new CodemodeSandbox({
      memoryLimitBytes: 32 * 1024 * 1024,
      timeoutMs: 180000,
      globals: [
        {
          name: "invoke",
          async execute(input, active) {
            const { name, args } = input as { name: string; args: unknown };
            ensure(names().includes(name), "程序无权调用此工具", 403);
            ensure(pending < 6, "请同时执行最多 6 个工具调用");
            ensure(
              Buffer.byteLength(JSON.stringify(input)) <= 300000,
              "工具参数过大",
            );
            if (++pending === 1) {
              clearTimeout(timer);
              remaining -= performance.now() - start;
            }
            try {
              const data = await tools[name].call(args, active.signal);
              // A cell often returns only a computed value. Keep newly discovered
              // directory instructions visible to the model alongside that value.
              if (tools.workspace_guide && !tools[name]?.external) {
                if (name === "workspace_request") guides.length = 0;
                if (typeof data?.workspaceGuide === "string")
                  guides.push(data.workspaceGuide);
              }
              const reply = {
                data,
                names: name === "workspace_request" ? names() : undefined,
              };
              ensure(
                Buffer.byteLength(JSON.stringify(reply)) <= 512000,
                "工具返回结果过大",
              );
              return reply;
            } finally {
              if (--pending === 0 && !controller.signal.aborted) {
                start = performance.now();
                timer = setTimeout(interrupt, remaining);
              }
            }
          },
        },
      ],
    });
    this.busy = true;
    try {
      const result = await sandbox.execute(
        `
        const state = load('state');
        function catalog(names) {
          return Object.freeze(Object.fromEntries(names.map(name => [name, async (args={}) => {
            const reply = await invoke({name,args});
            if (reply.names) tools = catalog(reply.names);
            return reply.data;
          }])));
        }
        let tools = catalog(${JSON.stringify(names())});
        const value = await (async () => {\n${code}\n})();
        store('state', state);
        return value ?? null;
      `,
        {
          signal: AbortSignal.any([signal, controller.signal]),
          store: { state: this.state, input: input ?? null },
        },
      );
      signal.throwIfAborted();
      controller.signal.throwIfAborted();
      if (!result.ok)
        throw new Problem(
          result.error.kind === "timeout"
            ? "程序超时"
            : result.error.message.slice(0, 1000),
        );
      ensure(!pending, "程序结束前请 await 所有工具调用");
      const state = result.storeWrites.set.state ?? this.state;
      ensure(
        Buffer.byteLength(JSON.stringify(state)) <= 256000,
        "程序状态超过 256 KB",
      );
      ensure(
        Buffer.byteLength(JSON.stringify([state, result.value])) <= 512000,
        "程序结果和状态合计过大",
      );
      this.state = state;
      const value = result.value ?? null;
      return guides.length
        ? withGuide({ result: value }, guides.join("\n\n"))
        : value;
    } finally {
      clearTimeout(timer);
      controller.abort();
      this.busy = false;
      await sandbox.close();
    }
  }
}
