import { nodeDefaults } from "../contracts/nodes.ts";
import {
  condition,
  matches,
  read,
  validateTree,
  type Facts,
  type Node,
} from "./evaluator.ts";

export type Status = "running" | "success" | "failure" | "cancelled";
type Options = {
  observeLeaf?: (
    path: string,
    node: Node,
    status: Status,
    started: boolean,
  ) => void;
  start?: (
    node: Node,
    path: string,
    signal: AbortSignal,
  ) => Promise<unknown> | void | "skip";
  stop?: () => void;
  paths?: Map<Node, string>;
  accept?: (node: Node) => boolean;
  cooldowns?: Record<string, number>;
  clock?: () => number;
};
type Frame = {
  node: Node;
  path: string;
  status: Status;
  error?: unknown;
  missing?: boolean;
  skipped?: boolean;
  claimed?: boolean;
  attempts: number;
  task?: AbortController;
  settled?: { value: unknown } | { error: unknown };
  timer?: NodeJS.Timeout;
  expired?: boolean;
  action?: Node;
};

export class BehaviorRun {
  root: Node;
  facts: Facts;
  options: Options;
  frames = new Map<string, Frame>();
  parents = new Map<string, string>();
  touched: Record<string, number> = {};
  wake = () => {};
  steps = 0;
  private stopAt?: string;
  constructor(root: Node, facts: Facts, options: Options = {}) {
    this.root = root;
    this.facts = {
      ...facts,
      results: Object.assign(Object.create(null), facts.results),
    };
    this.options = options;
  }
  trace(prefix?: string) {
    return [...this.frames.values()]
      .filter(
        ({ path }) =>
          !prefix || path === prefix || path.startsWith(prefix + "."),
      )
      .filter((frame) => !frame.skipped)
      .map(({ path, node, status, missing, attempts }) => ({
        path: prefix ? "root" + path.slice(prefix.length) : path,
        type: node.type,
        status,
        missing,
        attempts,
      }));
  }
  private halt(prefix?: string, reset = false) {
    for (const [path, frame] of this.frames) {
      if (prefix) {
        let ancestor: string | undefined = path;
        while (ancestor && ancestor !== prefix)
          ancestor = this.parents.get(ancestor);
        if (!ancestor) continue;
      }
      if (frame.status === "running") {
        frame.status = "cancelled";
        clearTimeout(frame.timer);
        frame.task?.abort();
      }
      if (reset) {
        delete this.touched[path];
        if (frame.node.output) delete this.facts.results[frame.node.output];
        this.frames.delete(path);
      }
    }
  }
  run(signal: AbortSignal, observe: () => void) {
    return new Promise<void>((resolve, reject) => {
      let pending = false;
      let done = false;
      const finish = () => {
        done = true;
        signal.removeEventListener("abort", this.wake);
        this.halt();
      };
      const advance = () => {
        pending = false;
        if (done) return;
        try {
          if (!signal.aborted) this.tick();
          if (signal.aborted) {
            this.halt();
            const root = this.frames.get("root");
            if (root) root.status = "cancelled";
          }
          observe();
          signal.throwIfAborted();
          const root = this.frames.get("root")!;
          if (root.status === "running") return;
          finish();
          if (root.error) reject(root.error);
          else resolve();
        } catch (error) {
          finish();
          reject(error);
        }
      };
      this.wake = () => {
        if (pending || done) return;
        pending = true;
        queueMicrotask(advance);
      };
      signal.addEventListener("abort", this.wake, { once: true });
      advance();
    });
  }
  tick() {
    return this.visit(this.root, "root");
  }
  private visit(node: Node, path: string): Frame {
    const existing = this.frames.get(path);
    if (existing && existing.status !== "running") return existing;
    const frame: Frame = existing ?? {
      node,
      path,
      status: "running",
      attempts: 1,
    };
    this.frames.set(path, frame);
    if (!existing && ++this.steps > 8192)
      throw new Error("本次执行超过节点次数上限");
    if (
      !existing &&
      (node.enabled === false ||
        (node.phase && node.phase !== this.facts.phase) ||
        (node.on && node.on !== this.facts.on) ||
        this.options.accept?.(node) === false)
    ) {
      frame.skipped = true;
      frame.status = "failure";
      return frame;
    }
    if (!existing)
      for (const guard of [node.requires, node.when, node.guard]) {
        if (!guard) continue;
        const match = matches(guard, this.facts);
        if (!match) {
          frame.missing = match === undefined || undefined;
          frame.status = "failure";
          return frame;
        }
      }
    frame.status = this.advance(frame);
    if (
      (node.type === "condition" || frame.action) &&
      (!existing || frame.status !== "running")
    )
      this.options.observeLeaf?.(path, node, frame.status, !existing);
    if (frame.status === "success" && frame.action?.type === "stop") {
      this.stopAt =
        frame.action.target === "branch" ? this.branchRoot(path) : "root";
      if (frame.action.target !== "branch") this.options.stop?.();
    }
    if (this.stopAt === path) {
      this.halt(path === "root" ? undefined : path);
      this.stopAt = undefined;
    }
    if (frame.status !== "running") clearTimeout(frame.timer);
    return frame;
  }
  private branchRoot(path: string): string {
    let cursor = path;
    while (true) {
      const frame = this.frames.get(cursor);
      if (frame?.node.rule) return cursor;
      const parent = this.parents.get(cursor);
      if (!parent) return cursor;
      const parentFrame = this.frames.get(parent);
      if (parentFrame?.node.mount) return cursor;
      cursor = parent;
    }
  }
  private advance(frame: Frame): Status {
    const { node, path } = frame;
    const { clock = Date.now, cooldowns, paths, start } = this.options;
    if (node.type === "condition") {
      const result = condition(node, this.facts);
      frame.missing = result === undefined || undefined;
      return result ? "success" : "failure";
    }
    if (!node.children) {
      if (!frame.task) {
        const task = (frame.task = new AbortController());
        const render = (template: string) =>
          String(template)
            .replace(/{{([\w.]+)}}/g, (_, key) =>
              String(read(this.facts, key) ?? ""),
            )
            .slice(0, 4000);
        const { rule, ...action } = node;
        frame.action = {
          ...action,
          text: render(node.template ?? node.reason ?? ""),
        };
        if (node.type === "remind")
          frame.action.subject = render(node.titleTemplate ?? "");
        frame.claimed = true;
        try {
          const result = start?.(frame.action, path, task.signal);
          if (result === "skip") {
            frame.action = undefined;
            return "success";
          }
          if (!result) return "success";
          const settle = (value: Frame["settled"]) => {
            if (task.signal.aborted) return;
            frame.settled = value;
            this.wake();
          };
          result.then(
            (value) => settle({ value }),
            (error) => settle({ error }),
          );
        } catch (error) {
          frame.settled = { error };
        }
      }
      if (!frame.settled) return "running";
      if ("error" in frame.settled) {
        frame.error = frame.settled.error ?? new Error("操作失败");
        return "failure";
      }
      if (node.output) this.facts.results[node.output] = frame.settled.value;
      return "success";
    }
    const children = node.children;
    const childPath = (index: number) =>
      paths?.get(children[index]) ?? `${path}.${index}`;
    const child = (index: number) => {
      const id = childPath(index);
      this.parents.set(id, path);
      const result = this.visit(children[index], id);
      if (result.claimed) frame.claimed = true;
      return result;
    };
    const fail = (source?: Frame): Status => {
      frame.error = source?.error;
      frame.missing = source?.missing;
      return "failure";
    };
    if (node.type === "sequence" || node.type === "selector") {
      let failed: Frame | undefined;
      for (const index of children.keys()) {
        const result = child(index);
        if (this.stopAt) return "success";
        if (result.status === "running") return "running";
        if (node.type === "sequence") {
          if (
            result.status === "failure" &&
            !(children[index].optional && !result.claimed)
          )
            return fail(result);
        } else if (node.failOnError && result.error) return fail(result);
        else if (result.status === "success") return "success";
        else if (!failed || result.error || (!failed.error && result.missing))
          failed = result;
      }
      return node.type === "sequence" ? "success" : fail(failed);
    }
    if (node.type === "parallel") {
      const results: Frame[] = [];
      let ceiling = Infinity;
      for (const index of children.keys()) {
        const rank = children[index].priority ?? 0;
        if (node.arbitrate && rank > ceiling) continue;
        const result = child(index);
        if (result.skipped) continue;
        if (node.arbitrate && result.claimed) ceiling = rank;
        results.push(result);
        if (this.stopAt) return "success";
      }
      if (!results.length && !node.arbitrate) return "failure";
      const failures = results.filter((result) => result.status === "failure");
      const failed = failures.find((result) => result.error);
      const any = node.policy === "any";
      const collect = node.policy === "collect";
      const success =
        any && results.some((result) => result.status === "success");
      const pending = results.filter((result) => result.status === "running");
      if (pending.length && !success && (collect || any || !failures.length))
        return "running";
      for (const result of pending) this.halt(result.path);
      if (
        collect &&
        !node.arbitrate &&
        !results.some((result) => result.status === "success")
      )
        return fail(failed);
      if (collect) return failed ? fail(failed) : "success";
      return (any ? success : !failures.length)
        ? "success"
        : fail(failed ?? failures.find((result) => result.missing));
    }
    if (node.type === "cooldown" && (cooldowns?.[path] ?? 0) > clock())
      return "failure";
    if (node.type === "timeout" && start) {
      if (frame.expired) {
        this.halt(childPath(0));
        frame.error = new Error("执行超时");
        return "failure";
      }
      frame.timer ??= setTimeout(
        () => {
          frame.expired = true;
          this.wake();
        },
        Number(node.seconds ?? nodeDefaults("timeout").seconds) * 1000,
      );
    }
    const result = child(0);
    if (this.stopAt) return "success";
    if (result.status === "running") return "running";
    if (result.missing) return fail(result);
    if (node.type === "force_success") return "success";
    if (node.type === "inverter")
      return result.status === "success" ? "failure" : "success";
    if (result.status === "failure") {
      if (
        node.type === "retry" &&
        frame.attempts <= Number(node.count ?? nodeDefaults("retry").count)
      ) {
        frame.attempts++;
        this.halt(result.path, true);
        if (!start) return this.advance(frame);
        this.wake();
        return "running";
      }
      return fail(result);
    }
    if (node.type === "cooldown")
      this.touched[path] =
        clock() + Number(node.seconds ?? nodeDefaults("cooldown").seconds) * 1000;
    return "success";
  }
  preview(path: string) {
    const frame = this.frames.get(path)!;
    const trace = this.trace(path);
    const touched: Record<string, number> = {};
    const plan: Node[] = [];
    for (const row of trace) {
      const key = path + row.path.slice(4);
      const current = this.frames.get(key)!;
      if (current.status !== "success") continue;
      if (this.touched[key]) touched[row.path] = this.touched[key];
      if (current.action && frame.status === "success")
        plan.push(current.action);
    }
    return {
      status: frame.missing ? "unknown" : frame.status,
      plan,
      trace,
      touched,
    };
  }
}
export function tick(
  root: Node,
  facts: Facts,
  cooldowns: Record<string, number> = {},
  now = Date.now(),
) {
  validateTree(root, "simulation");
  const run = new BehaviorRun(root, facts, { cooldowns, clock: () => now });
  run.tick();
  return run.preview("root");
}
