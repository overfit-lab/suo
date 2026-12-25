import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  digest,
  ensure,
  Problem,
  uid,
  type Store,
} from "../storage/index.ts";
import { sshNamespace, type SshTarget } from "../contracts/workspace.ts";
import { approvalExpiresAt, approvalIsLive } from "../contracts/approvals.ts";
import { sshConnectionError } from "./errors.ts";
import { RemoteConnection, RemoteHost } from "./remote.ts";

const agentScript = readFileSync(
  fileURLToPath(new URL("./agent.py", import.meta.url)),
  "utf8",
);
const agentBytes = Buffer.from(agentScript, "utf8");

type ScannedKey = {
  keyType: string;
  publicKey: string;
  fingerprint: string;
};

function fingerprintOf(blob: string) {
  return (
    "SHA256:" +
    createHash("sha256")
      .update(Buffer.from(blob, "base64"))
      .digest("base64")
      .replace(/=+$/, "")
  );
}

export async function scanHostKey(
  target: string,
  port: number,
): Promise<ScannedKey> {
  const bin = process.env.SUO_SSH_KEYSCAN_BIN || "ssh-keyscan";
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const proc = spawn(bin, ["-p", String(port), "-T", "5", target], {
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill("SIGKILL");
      reject(new Problem("Timed out getting the SSH host key fingerprint", 503));
    }, 10000);
    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    proc.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        error.message.includes("ENOENT")
          ? new Problem("ssh-keyscan not found; install the OpenSSH client")
          : sshConnectionError(error.message, null),
      );
    });
    proc.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const keys: ScannedKey[] = [];
      for (const line of stdout.split("\n")) {
        const text = line.trim();
        if (!text || text.startsWith("#")) continue;
        const parts = text.split(/\s+/);
        if (parts.length < 3) continue;
        keys.push({
          keyType: parts[1],
          publicKey: parts[2],
          fingerprint: fingerprintOf(parts[2]),
        });
      }
      if (!keys.length) {
        reject(
          stderr.trim() || code !== 0
            ? sshConnectionError(stderr, code)
            : new Problem("Cannot get the SSH host key fingerprint"),
        );
        return;
      }
      const rank = (keyType: string) =>
        keyType.includes("ed25519")
          ? 0
          : keyType.includes("ecdsa")
            ? 1
            : keyType.includes("rsa")
              ? 2
              : 3;
      keys.sort((left, right) => rank(left.keyType) - rank(right.keyType));
      resolve(keys[0]);
    });
  });
}

function hostKeyId(target: string, port: number) {
  return "hostkey_" + digest([target, port]).slice(0, 20);
}

export function trustedHostKey(store: Store, target: string, port: number) {
  return store.get(hostKeyId(target, port));
}

export function trustHostKey(
  store: Store,
  details: {
    target: string;
    port: number;
    fingerprint: string;
    keyType?: string;
    publicKey?: string;
  },
) {
  const existing = trustedHostKey(store, details.target, details.port);
  ensure(
    !existing || existing.fingerprint === details.fingerprint,
    "Remote host key changed; connection refused",
    403,
  );
  return store.put(
    "hostKey",
    {
      target: details.target,
      port: details.port,
      fingerprint: details.fingerprint,
      ...(details.keyType || existing?.keyType
        ? { keyType: details.keyType || existing?.keyType }
        : {}),
      ...(details.publicKey || existing?.publicKey
        ? { publicKey: details.publicKey || existing?.publicKey }
        : {}),
    },
    hostKeyId(details.target, details.port),
  );
}

export type HostKeyApprovalRequest = {
  conversationId: string;
  ssh: SshTarget;
  fingerprint: string;
  keyType: string;
  publicKey: string;
};

// Host key confirmation goes through this gateway. policy/approvals.ts can inject
// an implementation backed by Life.approval so behavior rules and centralized
// TTLs apply; the default writes the pending approval record directly.
export interface HostKeyApprovalGateway {
  pending(ssh: Pick<SshTarget, "target" | "port">): { fingerprint: string } | undefined;
  request(input: HostKeyApprovalRequest): void | Promise<void>;
}

export function hostKeyApprovalTitle(ssh: Pick<SshTarget, "target" | "port">) {
  return `Confirm SSH host ${ssh.target}:${ssh.port} fingerprint`;
}

export function hostKeyApprovalDetails(
  input: Omit<HostKeyApprovalRequest, "conversationId">,
) {
  return {
    hostKey: {
      target: input.ssh.target,
      port: input.ssh.port,
      user: input.ssh.user,
      fingerprint: input.fingerprint,
      keyType: input.keyType,
      publicKey: input.publicKey,
    },
  };
}

const approvalGateways = new WeakMap<Store, HostKeyApprovalGateway>();

export function registerHostKeyApprovalGateway(
  store: Store,
  gateway: HostKeyApprovalGateway,
) {
  approvalGateways.set(store, gateway);
}

export function defaultHostKeyApprovalGateway(
  store: Store,
): HostKeyApprovalGateway {
  return {
    pending(ssh) {
      const row = store
        .byStatus("approval", "pending")
        .find(
          (item) =>
            approvalIsLive(item.expires) && item.details?.hostKey?.target === ssh.target &&
            item.details?.hostKey?.port === ssh.port,
        );
      const fingerprint = row?.details?.hostKey?.fingerprint;
      return typeof fingerprint === "string" ? { fingerprint } : undefined;
    },
    request(input) {
      const details = hostKeyApprovalDetails(input);
      store.put("approval", {
        conversationId: input.conversationId,
        title: hostKeyApprovalTitle(input.ssh),
        type: "native",
        details,
        status: "pending",
        hash: digest(details),
        expires: approvalExpiresAt("native", details, store.prefs().approvalTimeoutMinutes),
      });
    },
  };
}

async function ensureTrusted(
  store: Store,
  ssh: SshTarget,
  conversationId: string,
  approvals: HostKeyApprovalGateway,
): Promise<ScannedKey & { id: string }> {
  const scanned = await scanHostKey(ssh.target, ssh.port);
  const existing = trustedHostKey(store, ssh.target, ssh.port);
  if (existing) {
    ensure(
      existing.fingerprint === scanned.fingerprint,
      "Remote host key changed; connection refused",
      403,
    );
    return {
      ...scanned,
      keyType: existing.keyType || scanned.keyType,
      publicKey: existing.publicKey || scanned.publicKey,
      id: existing.id,
    };
  }
  const pending = approvals.pending(ssh);
  if (pending) {
    ensure(
      pending.fingerprint === scanned.fingerprint,
      "Remote host key changed; connection refused",
      403,
    );
    throw new Problem(
      "Confirm the SSH host fingerprint in the approval card before reconnecting",
      403,
    );
  }
  await approvals.request({
    conversationId,
    ssh,
    fingerprint: scanned.fingerprint,
    keyType: scanned.keyType,
    publicKey: scanned.publicKey,
  });
  throw new Problem(
    "Confirm the SSH host fingerprint in the approval card before reconnecting",
    403,
  );
}

function remoteCommand() {
  return `python3 -u -c "import sys; exec(compile(sys.stdin.buffer.read(${agentBytes.length}).decode('utf-8'), '<suo-agent>', 'exec'))"`;
}

type PoolEntry = {
  key: string;
  connection: RemoteConnection;
  host: RemoteHost;
  knownHosts: string;
  lastUsed: number;
  timer?: NodeJS.Timeout;
};

export class SshHosts {
  store: Store;
  approvals: HostKeyApprovalGateway;
  pool = new Map<string, PoolEntry>();

  constructor(
    store: Store,
    approvals = approvalGateways.get(store) ?? defaultHostKeyApprovalGateway(store),
  ) {
    this.store = store;
    this.approvals = approvals;
  }

  private idleMs() {
    return Math.max(20, Number(process.env.SUO_SSH_IDLE_MS || 60000));
  }

  private touch(entry: PoolEntry) {
    entry.lastUsed = Date.now();
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (Date.now() - entry.lastUsed < this.idleMs()) {
        this.touch(entry);
      } else if (entry.connection.busy) {
        entry.timer = setTimeout(() => this.touch(entry), this.idleMs());
        entry.timer.unref();
      } else this.drop(entry.key);
    }, this.idleMs());
    entry.timer.unref();
  }

  private drop(key: string) {
    const entry = this.pool.get(key);
    if (!entry) return;
    this.pool.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    entry.connection.close();
    try {
      unlinkSync(entry.knownHosts);
    } catch {}
  }

  async host(ssh: SshTarget, conversationId: string): Promise<RemoteHost> {
    const key = sshNamespace(ssh);
    const existing = this.pool.get(key);
    if (existing?.connection.alive) {
      this.touch(existing);
      return existing.host;
    }
    if (existing) this.drop(key);
    const trusted = await ensureTrusted(this.store, ssh, conversationId, this.approvals);
    const runtime = join(this.store.home, "runtime");
    mkdirSync(runtime, { recursive: true, mode: 0o700 });
    const knownHosts = join(runtime, `ssh-${uid("kh")}.known_hosts`);
    const hostField = ssh.port === 22 ? ssh.target : `[${ssh.target}]:${ssh.port}`;
    writeFileSync(
      knownHosts,
      `${hostField} ${trusted.keyType} ${trusted.publicKey}\n`,
      { mode: 0o600 },
    );
    const bin = process.env.SUO_SSH_BIN || "ssh";
    const args = [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      `UserKnownHostsFile=${knownHosts}`,
      "-o",
      "GlobalKnownHostsFile=none",
      "-p",
      String(ssh.port),
      ...(ssh.user ? ["-l", ssh.user] : []),
      ssh.target,
      remoteCommand(),
    ];
    const proc = spawn(bin, args, {
      env: process.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const connection = new RemoteConnection(proc);
    proc.stdin!.write(agentBytes);
    try {
      await connection.request("hello", {}, 10000);
    } catch (error) {
      connection.close();
      try {
        unlinkSync(knownHosts);
      } catch {}
      throw error;
    }
    const host = new RemoteHost(connection, trusted.fingerprint);
    const entry: PoolEntry = {
      key,
      connection,
      host,
      knownHosts,
      lastUsed: Date.now(),
    };
    this.pool.set(key, entry);
    connection.onClose = () => {
      if (this.pool.get(key) === entry) {
        if (entry.timer) clearTimeout(entry.timer);
        this.pool.delete(key);
        try {
          unlinkSync(knownHosts);
        } catch {}
      }
    };
    this.touch(entry);
    return host;
  }

  close() {
    for (const key of [...this.pool.keys()]) this.drop(key);
  }
}

const managers = new WeakMap<Store, SshHosts>();

export function sshHosts(store: Store, approvals?: HostKeyApprovalGateway) {
  let manager = managers.get(store);
  if (!manager) {
    manager = new SshHosts(store, approvals);
    managers.set(store, manager);
  } else if (approvals) manager.approvals = approvals;
  return manager;
}

export function closeSshHosts(store: Store) {
  managers.get(store)?.close();
  managers.delete(store);
}
