import { action as actionProject } from "../packages/core/commands.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

export const KEY_ONE = Buffer.from("suo-fake-ssh-host-key-one").toString(
  "base64",
);
export const KEY_TWO = Buffer.from("suo-fake-ssh-host-key-two").toString(
  "base64",
);

export function fakeSsh(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "suo-ssh-bin-"));
  const keyFile = join(dir, "key.txt");
  const logFile = join(dir, "ssh.log");
  writeFileSync(keyFile, KEY_ONE);
  writeFileSync(logFile, "");
  writeFileSync(
    join(dir, "ssh-keyscan"),
    `#!/bin/sh
for arg in "$@"; do last="$arg"; done
printf '%s ssh-ed25519 %s\\n' "$last" "$(cat '${keyFile}')"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, "ssh"),
    `#!/bin/sh
last=""
prev=""
for arg in "$@"; do prev="$last"; last="$arg"; done
printf '%s\\n' "$prev" >> '${logFile}'
case "$prev" in
  dns.invalid) echo "ssh: Could not resolve hostname dns.invalid: Name or service not known" >&2; exit 255;;
  auth.invalid) echo "Permission denied (publickey)." >&2; exit 255;;
  nopython.invalid) echo "sh: 1: python3: not found" >&2; exit 127;;
  timeout.invalid) echo "Connection timed out" >&2; exit 255;;
esac
exec sh -c "$last"
`,
    { mode: 0o755 },
  );
  chmodSync(join(dir, "ssh"), 0o755);
  chmodSync(join(dir, "ssh-keyscan"), 0o755);
  const before = {
    ssh: process.env.SUO_SSH_BIN,
    keyscan: process.env.SUO_SSH_KEYSCAN_BIN,
  };
  process.env.SUO_SSH_BIN = join(dir, "ssh");
  process.env.SUO_SSH_KEYSCAN_BIN = join(dir, "ssh-keyscan");
  t.after(() => {
    if (before.ssh === undefined) delete process.env.SUO_SSH_BIN;
    else process.env.SUO_SSH_BIN = before.ssh;
    if (before.keyscan === undefined) delete process.env.SUO_SSH_KEYSCAN_BIN;
    else process.env.SUO_SSH_KEYSCAN_BIN = before.keyscan;
  });
  return {
    dir,
    keyFile,
    logFile,
    setKey: (key: string) => writeFileSync(keyFile, key),
    calls: () =>
      readFileSync(logFile, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
  };
}

export async function bindRemote(
  core: any,
  opts: { target: string; port: number; user?: string; folder: string },
) {
  const project = await actionProject(core, "main", "project.add", {
    title: "远端项目",
    kind: "ssh",
    target: opts.target,
    port: String(opts.port),
    ...(opts.user ? { user: opts.user } : {}),
    folder: opts.folder,
  });
  await assert.rejects(
    actionProject(core, "main", "project.bind", {
      id: project.id,
      confirmed: true,
    }),
    /Confirm the SSH host fingerprint in the approval card/,
  );
  const pending = core.s
    .byStatus("approval", "pending")
    .find((row: any) => row.details?.hostKey?.target === opts.target);
  assert.ok(pending, "expected host key approval");
  await core.decide(pending.id, true, pending.hash, pending.revision);
  const bound = await actionProject(core, "main", "project.bind", {
    id: project.id,
    confirmed: true,
  });
  return {
    project: bound,
    projectChat: core.conversations.new({ projectId: bound.id }).id as string,
  };
}
