import { transportOf } from "../contracts/models.ts";
import { isUserSource, type Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { refreshLearning } from "./batches.ts";

type Task = {
  report: Item;
  controller: AbortController;
  start: () => void;
  queued: boolean;
  valid: (source?: string) => boolean;
};

export class Maintenance {
  private tasks = new Map<string, Task>();
  private external?: string;

  constructor(store: Store) {
    store.events.on("event", ({ type, conversationId, ref }) => {
      const task = this.tasks.get(conversationId);
      if (type === "message.queued" || type === "message.running") {
        const message = store.findMessage(ref);
        if (message?.role === "user" && isUserSource(message.source)) {
          for (const active of this.tasks.values()) {
            if (!active.queued) continue;
            const ownsChat =
              active.report.conversationId === conversationId ||
              (Array.isArray(active.report.consumedStates) &&
                active.report.consumedStates.some(
                  (slice: { conversationId?: string }) =>
                    slice.conversationId === conversationId,
                ));
            if (ownsChat) active.controller.abort("foreground");
          }
        }
      } else if (
        ref === "preferences" ||
        ref === "bot_tree" ||
        type === "provider.updated" ||
        type.startsWith("project.")
      ) {
        if (!type.startsWith("project.")) refreshLearning(store);
        for (const active of this.tasks.values()) {
          if (!active.valid()) active.controller.abort("stale");
        }
      } else if (
        task &&
        (type.startsWith("conversation.") ||
          type.startsWith("message.") ||
          type.startsWith("approval.")) &&
        !task.valid(ref)
      ) {
        task.controller.abort("stale");
      }
    });
  }

  status() {
    const tasks = [...this.tasks.values()].map(
      ({ report, controller, queued }) => ({
        id: report.id,
        conversationId: report.conversationId,
        stage: report.stage,
        title: report.title,
        backend: report.backend,
        created: report.created,
        status: controller.signal.aborted
          ? "stopping"
          : queued
            ? "queued"
            : "running",
      }),
    );
    return { busy: tasks.length > 0, tasks };
  }

  owns(controller: AbortController) {
    return [...this.tasks.values()].some(
      (task) => task.controller === controller,
    );
  }

  stop(id?: string) {
    const targets = [...this.tasks.values()].filter(
      ({ report, controller }) =>
        !controller.signal.aborted && (!id || report.id === id),
    );
    for (const task of targets) task.controller.abort("stopped");
    return targets.length;
  }

  submit(
    report: Item,
    controller: AbortController,
    valid: Task["valid"],
    run: () => Promise<void>,
  ) {
    const external = transportOf(report.backend) === "acp";
    const ready = Promise.withResolvers<void>();
    const task: Task = {
      report,
      controller,
      valid,
      queued: true,
      start: () => {
        task.queued = false;
        if (external) this.external = report.id;
        ready.resolve(run());
      },
    };
    this.tasks.set(report.conversationId, task);
    if (!external || !this.external) task.start();
    else
      controller.signal.addEventListener("abort", () => ready.resolve(), {
        once: true,
      });
    return ready.promise;
  }

  release(report: Item) {
    this.tasks.delete(report.conversationId);
    if (this.external !== report.id) return;
    this.external = undefined;
    for (const task of this.tasks.values()) {
      if (!task.queued || task.controller.signal.aborted) continue;
      task.start();
      break;
    }
  }
}
