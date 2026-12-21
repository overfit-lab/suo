import { defaultProjectSettings } from "../contracts/project.ts";
import { profileFiles } from "../contracts/profile.ts";
import { userInstructionFiles } from "../contracts/workspace.ts";
import { canonical, containsPath } from "../permissions/directories.ts";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  openSync,
  closeSync,
  statSync,
  lstatSync,
  readSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  readdirSync,
  appendFileSync,
  linkSync,
} from "node:fs";
import { join, dirname, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { backup, DatabaseSync } from "node:sqlite";
import { Store, ensure, uid } from "./index.ts";
const magic = Buffer.from("SUOBKP01");
const homeDocuments = new Set<string>([
  ...Object.values(profileFiles),
  ...userInstructionFiles,
]);
function keyFor(pass: string, salt: Buffer) {
  ensure(
    pass.length >= 12,
    "请通过 SUO_BACKUP_PASSWORD 提供至少 12 个字符的备份口令",
  );
  return scryptSync(pass, salt, 32, { N: 65536, maxmem: 128 * 1024 * 1024 });
}
function workspaceRecord(name: string) {
  return (
    name.startsWith(defaultProjectSettings.folder + "/") &&
    name
      .split("/")
      .every(
        (part) =>
          part && part !== "." && part !== ".." && !/[\\:\x00-\x1f]/.test(part),
      )
  );
}
function* paths(folder: string): Generator<string> {
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory())
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const name = join(folder, item.name);
      if (item.isDirectory()) yield* paths(name);
      else if (item.isFile()) yield name;
    }
}
async function* records(home: string, snapshot: string) {
  for (const file of [
    snapshot,
    ...[...homeDocuments]
      .map((name) => join(home, name))
      .filter((file) => {
        const stat = lstatSync(file, { throwIfNoEntry: false });
        return stat?.isFile() && stat.nlink === 1;
      }),
    ...paths(join(home, "artifacts")),
    ...paths(join(home, defaultProjectSettings.folder)),
    ...paths(join(home, "tree")),
    ...[...paths(join(home, "memory"))].filter((p) => p.endsWith(".md")),
  ]) {
    const name =
      file === snapshot
        ? "suo.sqlite"
        : relative(home, file).replaceAll(sep, "/");
    if (name.startsWith(defaultProjectSettings.folder + "/")) {
      if (lstatSync(file).nlink !== 1) continue;
      ensure(workspaceRecord(name), `请检查工作区文件名 ${name}`);
    }
    const header = Buffer.from(JSON.stringify([name, statSync(file).size]));
    ensure(header.length <= 4096, "备份文件路径过长");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    yield length;
    yield header;
    yield* createReadStream(file);
  }
}
export async function exportHome(home: string, dest: string, pass: string) {
  ensure(existsSync(join(home, "suo.sqlite")), "没有可导出的数据库");
  ensure(!existsSync(dest), "备份文件已存在");
  ensure(
    !containsPath(
      canonical(join(resolve(home), defaultProjectSettings.folder)),
      canonical(resolve(dest)),
    ),
    "请选择内置工作区以外的备份位置",
  );
  const salt = randomBytes(16),
    nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", keyFor(pass, salt), nonce);
  const lock = join(home, "server.pid");
  ensure(!existsSync(lock), "请先停止服务");
  writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  const temp = dest + "." + uid() + ".tmp";
  let staging = "";
  try {
    staging = mkdtempSync(join(tmpdir(), "suo-backup-"));
    const snapshot = join(staging, "suo.sqlite");
    const db = new DatabaseSync(join(home, "suo.sqlite"), { readOnly: true });
    try {
      await backup(db, snapshot);
    } finally {
      db.close();
    }
    writeFileSync(temp, Buffer.concat([magic, salt, nonce]), {
      flag: "wx",
      mode: 0o600,
    });
    await pipeline(
      records(home, snapshot),
      createGzip(),
      cipher,
      createWriteStream(temp, { flags: "a" }),
    );
    appendFileSync(temp, cipher.getAuthTag());
    linkSync(temp, dest);
  } finally {
    rmSync(lock, { force: true });
    if (staging) rmSync(staging, { recursive: true, force: true });
    rmSync(temp, { force: true });
  }
}
async function extract(path: string, home: string) {
  const handle = openSync(path, "r");
  let offset = 0;
  const total = statSync(path).size;
  function read(size: number) {
    ensure(offset + size <= total, "备份内容不完整");
    const bytes = Buffer.alloc(size);
    ensure(readSync(handle, bytes, 0, size, offset) === size, "读取失败");
    offset += size;
    return bytes;
  }
  try {
    while (offset < total) {
      const length = read(4).readUInt32BE();
      ensure(length <= 4096, "记录头无效");
      const [name, size] = JSON.parse(read(length).toString());
      ensure(
        typeof name === "string" &&
          (homeDocuments.has(name) ||
            workspaceRecord(name) ||
            /^(suo\.sqlite|(artifacts|tree)\/[\w./-]+|memory\/(archive\/)?[\p{L}\p{N}_-]+\.md)$/u.test(
              name,
            )) &&
          !name.split("/").includes("..") &&
          Number.isSafeInteger(size) &&
          size >= 0 &&
          offset + size <= total,
        "备份记录无效",
      );
      const dest = join(home, name);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      if (size === 0) writeFileSync(dest, "", { mode: 0o600, flag: "wx" });
      else
        await pipeline(
          createReadStream(path, { start: offset, end: offset + size - 1 }),
          createWriteStream(dest, { flags: "wx", mode: 0o600 }),
        );
      offset += size;
    }
  } finally {
    closeSync(handle);
  }
}
export async function restoreHome(src: string, dest: string, pass: string) {
  ensure(!existsSync(dest), "请选择尚不存在的恢复目录");
  const size = statSync(src).size;
  ensure(size > 52, "备份不完整");
  const header = Buffer.alloc(36),
    tag = Buffer.alloc(16);
  const handle = openSync(src, "r");
  try {
    readSync(handle, header, 0, 36, 0);
    readSync(handle, tag, 0, 16, size - 16);
  } finally {
    closeSync(handle);
  }
  ensure(header.subarray(0, 8).equals(magic), "未知备份格式");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    keyFor(pass, header.subarray(8, 24)),
    header.subarray(24),
  );
  cipher.setAuthTag(tag);
  const staging = mkdtempSync(join(dirname(dest), ".suo-restore-")),
    compressed = join(staging, "verified.gz"),
    archive = join(staging, "data"),
    home = join(staging, "home");
  try {
    await pipeline(
      createReadStream(src, { start: 36, end: size - 17 }),
      cipher,
      createWriteStream(compressed, { mode: 0o600 }),
    );
    await pipeline(
      createReadStream(compressed),
      createGunzip(),
      createWriteStream(archive, { mode: 0o600 }),
    );
    await extract(archive, home);
    ensure(existsSync(join(home, "suo.sqlite")), "备份缺少数据库");
    const store = new Store(home);
    try {
      ensure(
        store.db.prepare("PRAGMA quick_check").get()?.quick_check === "ok",
        "数据库校验失败",
      );
      store.tx(() => {
        store.db
          .prepare("DELETE FROM items WHERE kind IN ('nativeSession','norm')")
          .run();
        for (const type of [
          "project",
          "skill",
          "connector",
          "rule",
          "approval",
          "task",
          "occurrence",
          "delivery",
          "intention",
          "chat",
        ])
          for (const row of store.all(type, undefined, -1)) {
            if (type === "project")
              store.patch(row.id, {
                directory: null,
                binding: null,
                identity: null,
                check: "",
                proactive: "off",
                programs: [],
              });
            if (type === "chat")
              store.patch(row.id, {
                backend: "",
                model: null,
                effort: null,
                permission: null,
              });
            if (type === "skill" || type === "rule")
              store.patch(row.id, { enabled: false, trust: null });
            if (type === "connector")
              store.patch(row.id, { allowed: [], enabled: false });
            if (
              type === "task" &&
              (row.temporaryWorkspace ||
                ["queued", "running"].includes(row.status))
            )
              store.patch(row.id, {
                status: "needs_review",
                temporaryWorkspace: null,
              });
            if (type === "approval" && row.status === "pending")
              store.patch(row.id, { status: "expired" });
            if (type === "intention" || type === "delivery")
              store.patch(row.id, { status: "paused" });
            if (type === "occurrence" && row.status === "queued")
              store.patch(row.id, { status: "paused" });
          }
        for (const msg of [...store.queue(), ...store.queue("steering")])
          store.updateMessage(msg.id, "interrupted");
        store.patch("preferences", {
          values: {
            ...store.prefs(),
            "agent.default": "",
            "agent.model": "",
            "agent.effort": "",
            "agent.worker": "",
            "agent.workerModel": "",
            "agent.workerEffort": "",
            "learning.mode": "frozen",
            "qq.enabled": "off",
          },
        });
        store.inbox(
          "main",
          "已从备份恢复",
          "已暂停自动化并撤销目录、外部工具与待批授权。请核对任务和模型设置。",
        );
      });
    } finally {
      store.close();
    }
    ensure(!existsSync(dest), "恢复目录已存在");
    renameSync(home, dest);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
