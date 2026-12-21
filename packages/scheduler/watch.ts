import { ignoredFolders } from "../contracts/workspace.ts";
import { enqueue } from "../events/index.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { projectWorkspace } from "../permissions/projects.ts";
import type { Life } from "../core/life.ts";
import { quiet } from "../autonomy/index.ts";
import type { Item } from "../contracts/index.ts";
import { err } from "../core/problem.ts";

// Run the same metadata scan on the host that owns the files. No file contents cross SSH.
const fingerprint = `python3 -I - <<'PY'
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
    for (const row of work.s.all("project")) {
      if (
        !row.binding ||
        !row.directory ||
        (!row.check && row.proactive === "off")
      )
        continue;
      active.add(row.id);
      const signature = JSON.stringify([row.binding, row.check, row.proactive]);
      let state = this.states.get(row.id);
      if (state?.signature !== signature) {
        state?.controller.abort();
        state = { signature, due: now, controller: new AbortController() };
        this.states.set(row.id, state);
      }
      if (!state.running && now >= state.due) {
        state.due = now + (row.projectKind === "ssh" ? 15000 : 4000);
        const running = this.scan(work, row, state)
          .catch((error) => {
            if (!state.controller.signal.aborted) {
              state.due = now + 60000;
              enqueue(work.s, "main", {
                kind: "project.check_failed",
                id: `${row.id}_${now}`,
                source: "project",
                projectId: row.id,
                title: row.title,
                notice: {
                  title: `${row.title} · Check failed`,
                  body: err(error),
                  sourceLabel: `项目 · ${row.title}`.slice(0, 80),
                  links: [
                    {
                      kind: "page",
                      page: "设置",
                      section: "projects",
                      label: "查看项目",
                    },
                  ],
                  ref: row.id,
                },
              });
            }
          })
          .finally(() => {
            state.running = undefined;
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
  private async scan(work: Life, row: Item, state: State) {
    const { s } = work;
    const signal = state.controller.signal;
    const grant = projectWorkspace(row)!;
    const run = async (command: string, seconds: number) => {
      const { host, root } = await openWorkspaceHost(s, grant, "main");
      signal.throwIfAborted();
      const job = host.exec(root, command, seconds, signal, true);
      await job.done;
      return job.state;
    };
    const scan = await run(fingerprint, 20);
    signal.throwIfAborted();
    if (scan.status !== "completed")
      throw new Error(scan.output || "Directory scan failed");
    const baseline = !state.fingerprint;
    if (scan.output === state.fingerprint) return;
    state.fingerprint = scan.output;
    const latest = s.get(row.id);
    if (latest?.revision !== row.revision) return;
    if (baseline && !row.check) return;
    const check = s.put("check", {
      projectId: row.id,
      binding: row.binding,
      title: row.title,
      status: row.check ? "running" : "completed",
      at: Date.now(),
      outcome: row.check ? undefined : "Directory updated",
    });
    if (row.check) {
      try {
        const result = await run(row.check, 120);
        if (!signal.aborted) {
          const after = await run(fingerprint, 20);
          if (after.status === "completed") state.fingerprint = after.output;
        }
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
      row.proactive !== "do" ||
      s.prefs().proactive === "off" ||
      quiet(s, Date.now())
    )
      return;
    for (const chat of s.all("chat"))
      if (chat.projectId === row.id && !chat.archived && !chat.origin)
        enqueue(s, chat.id, {
          kind: "project.changed",
          source: "project",
          projectId: row.id,
          id: check.id,
          title: row.title,
          outcome: s.need(check.id).outcome,
        });
  }
}
