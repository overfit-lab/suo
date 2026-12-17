import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ensure, Store, uid, digest, Problem } from "../storage/index.ts";

const image = process.env.SUO_SANDBOX_IMAGE || "";
const binds = [
  "/usr/bin/node",
  "/usr/lib",
  "/usr/lib64",
  "/lib",
  "/lib64",
  "/bin/node",
]
  .filter(existsSync)
  .flatMap((p) => ["--ro-bind", p, p]);
const base = [
  "--unshare-all",
  "--die-with-parent",
  "--new-session",
  "--cap-drop",
  "ALL",
  ...binds,
  "--proc",
  "/proc",
  "--dev",
  "/dev",
  "--tmpfs",
  "/tmp",
];
export function sandbox() {
  if (process.env.SUO_SANDBOX === "none") return "unavailable";
  if (
    process.platform === "linux" &&
    spawnSync("bwrap", [...base, "--", "/usr/bin/node", "-v"], {
      timeout: 2500,
      stdio: "ignore",
    }).status === 0 &&
    existsSync("/usr/bin/prlimit")
  )
    return "bubblewrap";
  if (
    /@sha256:[a-f\d]{64}$/.test(image) &&
    spawnSync("docker", ["image", "inspect", image], {
      timeout: 3000,
      stdio: "ignore",
    }).status === 0
  )
    return "docker";
  return "unavailable";
}
export const skillSchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(16384),
  program: z.string().max(120000).optional(),
  test: z.string().max(64000).optional(),
  check: z.string().max(32000).optional(),
  examples: z
    .array(z.object({ input: z.any(), expected: z.any() }))
    .max(30)
    .default([]),
});
export async function runProgram(
  skill: Record<string, any>,
  entry: "program" | "test" | "check",
  input: unknown,
  engine: string,
  signal?: AbortSignal,
  batch = false,
  timeout = 8000,
): Promise<any> {
  ensure(
    engine === "bubblewrap" ||
      engine === "docker" ||
      (engine === "local" && skill.trust === skill.hash && skill.hash),
    "隔离环境不可用，程序未启动。请配置沙盒或逐版授权本机执行。",
    503,
  );
  ensure(skill.program && skill[entry], "没有对应的可执行程序");
  signal?.throwIfAborted();
  const data = JSON.stringify(batch ? { batch: input } : { value: input });
  ensure(Buffer.byteLength(data) <= 2097152, "技能输入超过 2 MiB");
  const dir = mkdtempSync(join(tmpdir(), "suo-run-"));
  try {
    copyFileSync(
      new URL("../../apps/skill-runner/run.mjs", import.meta.url),
      join(dir, "run.mjs"),
    );
    for (const name of ["program", "test", "check"])
      if (skill[name])
        writeFileSync(join(dir, name + ".mjs"), skill[name], { mode: 0o444 });
    const args = ["--max-old-space-size=96", "run.mjs", entry];
    const command =
      engine === "bubblewrap"
        ? [
            "/usr/bin/prlimit",
            "--cpu=6",
            "--fsize=2097152",
            "--nofile=128",
            "--nproc=80",
            "--",
            "/usr/bin/bwrap",
            ...base,
            "--ro-bind",
            dir,
            "/skill",
            "--chdir",
            "/skill",
            "--",
            "/usr/bin/node",
            ...args,
          ]
        : engine === "docker"
          ? [
              "docker",
              "run",
              "--pull=never",
              "-i",
              "--rm",
              "--network=none",
              "--read-only",
              "--cap-drop=ALL",
              "--user=65534:65534",
              "--pids-limit=40",
              "--memory=192m",
              "--cpus=1",
              "--security-opt=no-new-privileges",
              "--mount",
              `type=bind,source=${dir},target=/skill,readonly`,
              "-w",
              "/skill",
              image,
              "node",
              ...args,
            ]
          : [process.execPath, ...args];
    if (engine === "docker") {
      const { chmodSync } = await import("node:fs");
      chmodSync(dir, 0o755);
    }
    return await new Promise((resolve, reject) => {
      const proc = spawn(command[0], command.slice(1), {
        cwd: dir,
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "C.UTF-8",
          ...(engine === "docker" ? { HOME: process.env.HOME } : {}),
        },
        windowsHide: true,
      });
      let stdout = "",
        stderr = "",
        reason = "";
      const stop = (why: string) => {
        reason = why;
        proc.kill("SIGKILL");
      };
      const cancel = () => stop("技能已取消");
      const timer = setTimeout(() => stop("技能运行超时"), timeout);
      signal?.addEventListener("abort", cancel, { once: true });
      proc.stdout.setEncoding("utf8").on("data", (chunk) => {
        stdout += chunk;
        if (stdout.length > 2097152) stop("输出过大");
      });
      proc.stderr.setEncoding("utf8").on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-2000);
      });
      proc.on("error", reject);
      proc.stdin.on("error", () => {});
      proc.stdin.end(data);
      proc.on("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (code !== 0 || reason)
          return reject(
            new Problem(reason || stderr.slice(0, 900) || "程序异常退出"),
          );
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Problem("技能未返回有效 JSON"));
        }
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export class Skills {
  store: Store;
  engine: string;
  constructor(store: Store) {
    this.store = store;
    this.engine = sandbox();
  }
  learn(chat: string, input: unknown, priorId?: string, source?: string) {
    const draft = skillSchema.parse(input);
    const mode = this.store.prefs()["learning.mode"];
    ensure(!["off", "frozen"].includes(mode), "学习已暂停");
    ensure(!draft.program === !draft.test, "程序和测试需要同时提交");
    const previous = priorId ? this.store.need(priorId, "skill") : undefined;
    ensure(!previous || previous.chat === chat, "技能归属不匹配");
    const skillId = previous?.skillId || uid("package");
    const version =
      1 +
      Math.max(
        0,
        ...this.store
          .all("skill")
          .filter((s) => s.skillId === skillId)
          .map((s) => s.version),
      );
    return this.store.put("skill", {
      ...draft,
      skillId,
      version,
      hash: digest(draft),
      source,
      chat,
      status: "proposed",
      history: [],
      enabled: false,
      kindName: draft.program ? "program" : "instructions",
    });
  }
  async run(
    id: string,
    entry: "program" | "test" | "check",
    value: any,
    signal?: AbortSignal,
    batch = false,
  ) {
    const skill = this.store.need(id, "skill");
    ensure(this.store.prefs()["learning.mode"] !== "off", "学习已关闭");
    ensure(
      digest(skillSchema.parse(skill)) === skill.hash,
      "程序版本摘要不匹配，停止执行",
    );
    return runProgram(
      skill,
      entry,
      value,
      skill.trust === skill.hash ? "local" : this.engine,
      signal,
      batch,
    );
  }
  async test(id: string, signal?: AbortSignal) {
    const skill = this.store.need(id, "skill");
    ensure(this.store.prefs()["learning.mode"] !== "off", "学习已关闭");
    ensure(skill.program, "说明型技能没有程序可测试");
    let ok = false;
    let reason = "";
    try {
      const tested = await this.run(id, "test", {}, signal);
      ensure(
        tested === true || tested?.ok === true,
        "测试 main() 需返回 true 或 {ok:true}",
      );
      for (const sample of skill.examples) {
        const got = await this.run(id, "program", sample.input, signal);
        ensure(isDeepStrictEqual(got, sample.expected), "回放结果与预期不符");
      }
      ok = true;
    } catch (error) {
      reason = (error as Error).message;
    }
    const result = {
      ok,
      reason,
      time: Date.now(),
      samples: skill.examples.length,
    };
    this.store.put("skillTest", { skill: id, chat: skill.chat, ...result });
    return this.store.patch(id, {
      tested: result,
      status: !ok
        ? "proposed"
        : skill.status === "effective"
          ? "effective"
          : "provisional",
      enabled: ok && skill.enabled,
    });
  }
  verify(id: string, passed: boolean, proof: string) {
    const skill = this.store.need(id, "skill");
    ensure(skill.tested?.ok, "请先完成自测");
    const history = [...skill.history, { passed, proof, at: Date.now() }].slice(
      -10,
    );
    const ratio = history.filter((row) => row.passed).length / history.length;
    const demote = history.length >= 3 && ratio < 0.25;
    const effective = !demote && (ratio >= 0.8 || skill.status === "effective");
    const enabled =
      effective &&
      (skill.enabled ||
        (skill.status !== "effective" &&
          this.store.prefs()["learning.mode"] === "on"));
    if (demote)
      this.store.inbox(
        skill.chat,
        "技能暂停 · " + skill.title,
        "近期核验未通过，请检查输入与程序版本",
      );
    return this.store.patch(id, {
      history,
      enabled,
      status: demote ? "proposed" : effective ? "effective" : "provisional",
    });
  }
  async execute(
    id: string,
    input: any,
    signal?: AbortSignal,
    batch = false,
    trial = false,
    receipt = uid("skillRun"),
  ) {
    const skill = this.store.need(id, "skill");
    ensure(
      this.store.prefs()["learning.mode"] !== "off" &&
        skill.tested?.ok &&
        (trial || (skill.status === "effective" && skill.enabled)),
      "该版本尚未通过核验或已经停用",
    );
    const result = await this.run(id, "program", input, signal, batch);
    const items = batch ? result : [result];
    ensure(
      Array.isArray(items) &&
        items.length === (batch ? input.length : 1) &&
        items.every(
          (row) =>
            row &&
            ["ok", "escalate", "needs_input", "failed"].includes(row.status),
        ),
      "技能输出不符合契约",
    );
    const completed = items.every((row) => row.status === "ok");
    let checked: boolean | undefined;
    if (skill.check && completed) {
      const verdict = await this.run(id, "check", { input, result }, signal);
      checked = verdict === true || verdict?.ok === true;
    }
    this.store.tx(() => {
      const counted = checked !== undefined && (!trial || !checked);
      this.store.put(
        "skillRun",
        {
          chat: skill.chat,
          skill: id,
          hash: skill.hash,
          inputDigest: digest(input),
          resultDigest: digest(result),
          status: completed && checked !== false ? "completed" : "needs_review",
          checked,
          counted,
          trial,
        },
        receipt,
      );
      if (counted) this.verify(id, checked === true, receipt);
    });
    ensure(checked !== false, "结果检查未通过");
    return result;
  }
}
