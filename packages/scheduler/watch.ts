import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ignoredFolders } from "../contracts/workspace.ts";
import { enqueue } from "../events/index.ts";
import { openWorkspaceHost } from "../host/open.ts";
import type { SchedulerHost } from "./types.ts";
import { quiet } from "../autonomy/index.ts";
import { mainConversationId, type Item } from "../contracts/index.ts";
import { err } from "../shared/primitives.ts";

const LOCAL_DEBOUNCE_MS = 1500;
const LOCAL_FALLBACK_POLL_MS = 30_000;
const SSH_POLL_MS = 30_000;
const ERROR_BACKOFF_MS = 60_000;

const remoteFingerprint = `python3 -I - <<'PY'
import hashlib,os,stat
h=hashlib.sha256()
for root,dirs,files in os.walk('.'):
    dirs[:]=sorted(d for d in dirs if d not in ${JSON.stringify(ignoredFolders)})
    for f in sorted(files):
        p=os.path.join(root,f)
        try: st=os.lstat(p)
        except FileNotFoundError: continue
        if stat.S_ISREG(st.st_mode): h.update(repr((p,st.st_size,st.st_mtime_ns,st.st_mode)).encode())
print(h.hexdigest())
PY`;

function ignoredRelative(filename: string | null | undefined) {
  if (!filename) return false;
  return filename
    .split(/[\\/]+/)
    .some((segment) => ignoredFolders.includes(segment));
}

async function localFingerprint(root: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  const pending = [root];
  while (pending.length) {
    signal.throwIfAborted();
    const directory = pending.pop()!;
    for (const name of (await readdir(directory)).sort()) {
      signal.throwIfAborted();
      const path = join(directory, name);
      const info = await lstat(path, { bigint: true }).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (info?.isDirectory() && !ignoredFolders.includes(name))
        pending.push(path);
      if (info?.isFile())
        hash.update(`${path}\0${info.size}:${info.mtimeNs}:${info.mode}\0`);
    }
  }
  return hash.digest("hex");
}

type State = {
  signature: string;
  fingerprint?: string;
  due: number;
  controller: AbortController;
  running?: Promise<void>;
  watcher?: FSWatcher;
  debounce?: ReturnType<typeof setTimeout>;
  dirty: boolean;
  initialized: boolean;
};

export class ProjectWatcher {
  private states = new Map<string, State>();
  private pending = new Set<Promise<void>>();

  sync(work: SchedulerHost, now: number) {
    const active = new Set<string>();
    for (const project of work.s.all("project")) {
      if (!project.binding || !project.directory) continue;
      const isSsh = project.projectKind === "ssh";
      const hasCheck = !!project.check;
      const proactiveDo = project.proactive === "do";
      // Only watch projects that have an explicit check command or active proactive monitoring.
      if (!hasCheck && !proactiveDo) continue;
      active.add(project.id);
      const signature = JSON.stringify([
        project.binding,
        project.check,
        project.proactive,
        project.projectKind,
      ]);
      let state = this.states.get(project.id);
      if (state?.signature !== signature) {
        this.disposeState(state);
        state = {
          signature,
          due: now,
          controller: new AbortController(),
          dirty: true,
          initialized: false,
        };
        this.states.set(project.id, state);
        if (!isSsh) this.attachLocalWatcher(work, project, state);
      }
      const needsPoll = isSsh || !state.watcher;
      const shouldScan =
        !state.running &&
        now >= state.due &&
        (!state.initialized || state.dirty || needsPoll);
      if (shouldScan) {
        state.dirty = false;
        state.due = isSsh
          ? now + SSH_POLL_MS
          : state.watcher
            ? Number.POSITIVE_INFINITY
            : now + LOCAL_FALLBACK_POLL_MS;
        this.launchScan(work, project, state);
      }
    }
    for (const id of [...this.states.keys()])
      if (!active.has(id)) this.stop(id);
  }

  private attachLocalWatcher(work: SchedulerHost, project: Item, state: State) {
    try {
      const grant = work.projects.workspace(project.id);
      if (!grant || grant.ssh) return;
      const root = work.workspaces.verify(grant);
      const watcher = watch(root, { recursive: true }, (_event, filename) => {
        if (state.controller.signal.aborted) return;
        if (ignoredRelative(typeof filename === "string" ? filename : undefined))
          return;
        state.dirty = true;
        if (state.debounce) clearTimeout(state.debounce);
        state.debounce = setTimeout(() => {
          state.debounce = undefined;
          if (state.controller.signal.aborted || state.running) return;
          const latest = work.s.get(project.id);
          if (!latest) return;
          state.dirty = false;
          this.launchScan(work, latest, state);
        }, LOCAL_DEBOUNCE_MS);
        state.debounce.unref();
      });
      watcher.on("error", () => {
        watcher.close();
        if (state.watcher === watcher) {
          state.watcher = undefined;
          state.due = Date.now() + LOCAL_FALLBACK_POLL_MS;
        }
      });
      state.watcher = watcher;
    } catch {
      state.watcher = undefined;
    }
  }

  private launchScan(work: SchedulerHost, project: Item, state: State) {
    const running = this.scan(work, project, state)
      .then(() => {
        state.initialized = true;
      })
      .catch((error) => {
        if (!state.controller.signal.aborted) {
          const failedAt = Date.now();
          state.due = failedAt + ERROR_BACKOFF_MS;
          enqueue(work.s, mainConversationId, {
            kind: "project.check_failed",
            id: `${project.id}_${failedAt}`,
            source: "project",
            projectId: project.id,
            title: project.title,
            error: err(error),
          });
        }
      })
      .finally(() => {
        state.running = undefined;
        this.pending.delete(running);
        if (
          state.dirty &&
          !state.controller.signal.aborted &&
          state.watcher &&
          Date.now() >= state.due
        ) {
          const latest = work.s.get(project.id);
          if (latest) {
            state.dirty = false;
            this.launchScan(work, latest, state);
          }
        }
      });
    state.running = running;
    this.pending.add(running);
  }

  private disposeState(state?: State) {
    if (!state) return;
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = undefined;
    state.watcher?.close();
    state.watcher = undefined;
    state.controller.abort();
  }

  stop(id: string) {
    this.disposeState(this.states.get(id));
    this.states.delete(id);
  }

  async close() {
    for (const state of this.states.values()) this.disposeState(state);
    this.states.clear();
    await Promise.all(this.pending);
  }

  private async scan(work: SchedulerHost, project: Item, state: State) {
    const { s } = work;
    const signal = state.controller.signal;
    const grant = work.projects.workspace(project.id);
    if (!grant) return;
    const run = async (command: string, seconds: number) => {
      const { host, root } = await openWorkspaceHost(
        s,
        grant,
        mainConversationId,
      );
      signal.throwIfAborted();
      const job = host.exec(
        root,
        command,
        seconds,
        signal,
        grant.ssh ? { mode: "sandbox" } : undefined,
      );
      await job.done;
      return job.state;
    };
    const fingerprint = async () => {
      if (!grant.ssh) {
        const root = work.workspaces.verify(grant);
        return localFingerprint(
          root,
          AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        );
      }
      const scan = await run(remoteFingerprint, 20);
      if (scan.status !== "completed")
        throw new Error(scan.output || "Directory scan failed");
      return scan.output;
    };
    const current = await fingerprint();
    signal.throwIfAborted();
    const baseline = !state.fingerprint;
    if (current === state.fingerprint) return;
    state.fingerprint = current;
    const latest = s.get(project.id);
    if (latest?.revision !== project.revision) return;
    if (baseline && !project.check) return;
    const check = s.put("check", {
      projectId: project.id,
      binding: project.binding,
      title: project.title,
      status: project.check ? "running" : "completed",
      at: Date.now(),
      outcome: project.check ? undefined : "Directory updated",
    });
    if (project.check) {
      try {
        const result = await run(project.check, 120);
        if (!signal.aborted) state.fingerprint = await fingerprint();
        s.patch(check.id, {
          status: result.status,
          exitCode: result.exitCode,
          outcome:
            result.output.slice(-8192) ||
            (result.status === "completed" ? "Check passed" : "Check failed"),
        });
      } catch (error) {
        s.patch(check.id, { status: "failed", outcome: err(error) });
        throw error;
      }
    }
    if (
      signal.aborted ||
      baseline ||
      project.proactive !== "do" ||
      s.prefs().proactive === "off" ||
      quiet(s, Date.now())
    )
      return;
    enqueue(s, mainConversationId, {
      kind: "project.changed",
      source: "project",
      projectId: project.id,
      id: check.id,
      title: project.title,
      outcome: s.need(check.id).outcome,
    });
  }
}
