import { createHash } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ignoredFolders } from "../contracts/workspace.ts";
import { enqueue } from "../events/index.ts";
import { openWorkspaceHost } from "../host/open.ts";
import type { Life } from "../core/life.ts";
import { quiet } from "../autonomy/index.ts";
import type { Item } from "../contracts/index.ts";
import { err } from "../core/problem.ts";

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
      if (info?.isDirectory() && !ignoredFolders.includes(name)) pending.push(path);
      if (info?.isFile()) hash.update(`${path}\0${info.size}:${info.mtimeNs}:${info.mode}\0`);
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
};

export class ProjectWatcher {
  private states = new Map<string, State>();
  private pending = new Set<Promise<void>>();

  sync(work: Life, now: number) {
    const active = new Set<string>();
    for (const project of work.s.all("project")) {
      if (
        !project.binding ||
        !project.directory ||
        (!project.check && project.proactive === "off")
      )
        continue;
      active.add(project.id);
      const signature = JSON.stringify([
        project.binding,
        project.check,
        project.proactive,
      ]);
      let state = this.states.get(project.id);
      if (state?.signature !== signature) {
        state?.controller.abort();
        state = { signature, due: now, controller: new AbortController() };
        this.states.set(project.id, state);
      }
      if (!state.running && now >= state.due) {
        state.due = now + (project.projectKind === "ssh" ? 15000 : 4000);
        const running = this.scan(work, project, state)
          .catch(() => {
            if (!state!.controller.signal.aborted) {
              state!.due = now + 60000;
              const conversationId =
                work.s.get(String(project.conversationId))?.id ?? "main";
              enqueue(work.s, conversationId, {
                kind: "project.check_failed",
                id: `${project.id}_${now}`,
                source: "project",
                projectId: project.id,
                title: project.title,
              });
            }
          })
          .finally(() => {
            state!.running = undefined;
            this.pending.delete(running);
          });
        state.running = running;
        this.pending.add(running);
      }
    }
    for (const id of this.states.keys()) if (!active.has(id)) this.stop(id);
  }

  stop(id: string) {
    this.states.get(id)?.controller.abort();
    this.states.delete(id);
  }

  async close() {
    for (const state of this.states.values()) state.controller.abort();
    await Promise.all(this.pending);
  }

  private async scan(work: Life, project: Item, state: State) {
    const { s } = work;
    const signal = state.controller.signal;
    const grant = work.projects.workspace(project.id);
    if (!grant) return;
    const conversationId =
      s.get(String(project.conversationId))?.id ?? "main";
    const run = async (command: string, seconds: number) => {
      const { host, root } = await openWorkspaceHost(
        s,
        grant,
        conversationId,
      );
      signal.throwIfAborted();
      const job = host.exec(root, command, seconds, signal, grant.ssh ? { mode: "sandbox" } : undefined);
      await job.done;
      return job.state;
    };
    const fingerprint = async () => {
      if (!grant.ssh) {
        const root = work.workspaces.verify(grant);
        return localFingerprint(root, AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
      }
      const scan = await run(remoteFingerprint, 20);
      if (scan.status !== "completed") throw new Error(scan.output || "Directory scan failed");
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
    enqueue(s, conversationId, {
      kind: "project.changed",
      source: "project",
      projectId: project.id,
      id: check.id,
      title: project.title,
      outcome: s.need(check.id).outcome,
    });
  }
}
