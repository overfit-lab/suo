import { parentPort, workerData } from "node:worker_threads";
import { getQuickJS } from "quickjs-emscripten";

// Only strings cross the QuickJS boundary. No module loader, Node globals or
// host objects are installed. A fresh worker is discarded after each cell.
const vm = (await getQuickJS()).newContext();
vm.runtime.setMemoryLimit(32 * 1024 * 1024);
vm.runtime.setMaxStackSize(512 * 1024);
let remaining = 2500;
let started = performance.now();
vm.runtime.setInterruptHandler(() => performance.now() - started > remaining);
const pending = new Map();
let next = 0;
vm.newFunction("request", (name, args) => {
  if (pending.size >= 6) throw Error("请同时执行最多 6 个工具调用");
  const json = vm.getString(args);
  if (json.length > 300000) throw Error("工具参数过大");
  const deferred = vm.newPromise();
  pending.set(++next, deferred);
  parentPort.postMessage({ id: next, name: vm.getString(name), json });
  return deferred.handle;
}).consume((fn) => vm.setProp(vm.global, "request", fn));
const program = `
(async function(request, state) {
  'use strict';
  function catalog(names) {
    const methods = Object.create(null);
    for (const name of names) {
      methods[name] = async (args={}) => {
        const reply = JSON.parse(await request(name, JSON.stringify(args)));
        if ('error' in reply) throw new Error(reply.error);
        if (reply.names) tools = catalog(reply.names);
        return reply.data;
      };
    }
    return Object.freeze(methods);
  }
  let tools = catalog(${JSON.stringify(workerData.names)});
  const result = await (async () => {\n${workerData.code}\n})();
  return JSON.stringify({result:result ?? null,state});
})(request, JSON.parse(${JSON.stringify(workerData.state)}))`;
const task = vm.unwrapResult(vm.evalCode(program));
function pump() {
  while (vm.runtime.hasPendingJob()) {
    vm.unwrapResult(vm.runtime.executePendingJobs(512));
    if (performance.now() - started >= remaining) throw Error("程序超时");
  }
  const status = vm.getPromiseState(task);
  if (status.type === "pending") {
    if (!pending.size) throw Error("程序等待的 Promise 无法完成");
  } else if (status.type === "rejected") {
    throw Error(vm.dump(status.error)?.message || vm.getString(status.error));
  } else {
    if (pending.size) throw Error("程序结束前请 await 所有工具调用");
    const json = vm.getString(status.value);
    if (json.length > 512000) throw Error("程序结果和状态合计过大");
    parentPort.postMessage({ json });
  }
  remaining -= performance.now() - started;
  if (remaining <= 0) throw Error("程序超时");
}
parentPort.on("message", ({ id, json }) => {
  started = performance.now();
  const call = pending.get(id);
  pending.delete(id);
  vm.newString(json).consume((value) => call.resolve(value));
  call.dispose();
  pump();
});
pump();
