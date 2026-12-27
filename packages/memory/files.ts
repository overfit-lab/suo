import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { digest, ensure, uid, type Store } from "../storage/index.ts";
import {
  memoryContentSchema as contentSchema,
  memoryKeySchema as keySchema,
  memoryScopes as scopes,
} from "../contracts/memory.ts";

// Adapted from The Harness, harness_agent/memory/state.py. See LICENSE.
export { contentSchema, keySchema, scopes };
const header = z
  .object({
    key: keySchema,
    scope: scopes,
    source: z.string().nullish(),
    generated_key: z.boolean().optional(),
    source_message_id: z.string().optional(),
    source_project: z.string().optional(),
    recorded_at: z.number().optional(),
    updated: z.number().optional(),
    origin_sent_at: z.number().optional(),
    origin_tz: z.string().optional(),
    expires_at: z.number().optional(),
    status: z.enum(["proposed", "confirmed"]).default("confirmed"),
    conversation: z.string().optional(),
    project: z.string().optional(),
    visibility: z.enum(["private", "shared"]).default("shared"),
    provenance: z.enum(["own", "peer", "owner_verified"]).optional(),
    approved_at: z.number().optional(),
    approved_by: z.string().optional(),
    archived_at: z.number().optional(),
    archive_reason: z.string().optional(),
    outline: z.string().optional(),
    sealed_payload: z.string().optional(),
    pending_content: contentSchema.optional(),
    pinned: z.boolean().optional(),
    revision: z.number().int().positive().default(1),
    id: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,120}$/)
      .optional(),
  })
  .refine((h) =>
    h.scope === "project"
      ? !!h.project
      : h.scope !== "conversation" || !!h.conversation,
  );
export type Head = z.infer<typeof header>;

export function address(
  h: Pick<Head, "scope" | "key" | "conversation" | "project">,
) {
  const prefix = {
    private: "global",
    project: `project:${h.project}`,
    conversation: `conversation:${h.conversation}`,
    scoped: "scoped",
  };
  return `${prefix[h.scope]}:${h.key}`;
}

function filename(h: Head) {
  const slug = h.key
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  const target =
    h.scope === "conversation"
      ? h.conversation
      : h.scope === "project"
        ? h.project
        : "";
  const seed = h.scope === "private" ? h.key : `${h.scope}:${target}:${h.key}`;
  // The Harness hashes the canonical JSON string, including its quotes.
  const suffix = digest(JSON.stringify(seed)).slice(0, 8);
  return `${Array.from(slug).slice(0, 48).join("") || "entry"}-${suffix}.md`;
}

export function writeMemoryFile(path: string, content: string) {
  const temp = path + "." + uid() + ".tmp";
  try {
    writeFileSync(temp, content, { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function memoryMetadata(text: string) {
  const meta: Record<string, unknown> = {};
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const raw = line.slice(colon + 1).trim();
    const key = line.slice(0, colon).trim();
    try {
      meta[key] = JSON.parse(raw);
    } catch {
      meta[key] = raw;
    }
  }
  return meta;
}

export function memoryId(addr: string) {
  return "memory_" + digest(addr).slice(0, 20);
}

function parse(data: string) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(
    data.replaceAll("\r\n", "\n"),
  );
  ensure(match, "Check the memory file format");
  const meta = memoryMetadata(match[1]);
  return { head: header.parse(meta), body: contentSchema.parse(match[2]) };
}

function fileStamp(stat: {
  dev: bigint;
  ino: bigint;
  ctimeNs: bigint;
  mtimeNs: bigint;
  size: bigint;
}) {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join("-");
}

function buildEntry(
  file: string,
  archived: boolean,
  mtimeMs: bigint,
  stamp: string,
  raw: string,
  cached?: Entry,
): Entry {
  const { head, body } = parse(raw);
  const { sealed_payload, ...publicHead } = head;
  return {
    ...publicHead,
    visibility: sealed_payload ? "private" : head.visibility,
    revision:
      cached && cached.revision >= head.revision
        ? cached.revision + 1
        : head.revision,
    updated: head.updated ?? Number(mtimeMs) / 1000,
    id: head.id || memoryId(address(head)),
    address: address(head),
    file,
    archived,
    preview: [...body].slice(0, 48).join(""),
    stamp,
  };
}

export type Entry = Head & {
  id: string;
  file: string;
  address: string;
  stamp: string;
  updated: number;
  archived: boolean;
  preview: string;
};

export class Files {
  dir: string;
  entries = new Map<string, Entry>();
  byAddress = new Map<string, Entry>();
  errors: string[] = [];
  private store?: Store;
  private signature = "";
  private stamps = new Map<string, Entry>();

  constructor(home: string, store?: Store) {
    this.store = store;
    this.dir = join(home, "memory");
    for (const path of [this.dir, join(this.dir, "archive")]) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      ensure(lstatSync(path).isDirectory(), "Check the memory directory");
    }
    this.loadCache();
    this.refresh();
  }

  private loadCache() {
    if (!this.store) return;
    try {
      const rows = this.store.db
        .prepare("SELECT file, meta_json FROM memory_entries")
        .all() as Array<{ file: string; meta_json: string }>;
      for (const row of rows) {
        const entry = JSON.parse(row.meta_json) as Entry;
        if (
          !entry.sealed_payload &&
          typeof entry.preview === "string" &&
          entry.file === row.file &&
          entry.address === address(header.parse(entry))
        ) {
          this.stamps.set(row.file, entry);
        }
      }
    } catch {
      this.stamps.clear();
    }
  }

  private persistCache(files: Map<string, Entry>) {
    if (!this.store) return;
    const db = this.store.db;
    this.store.tx(() => {
      db.prepare("DELETE FROM memory_entries").run();
      const insert = db.prepare(
        "INSERT INTO memory_entries(id, file, stamp, meta_json) VALUES(?, ?, ?, ?)",
      );
      for (const entry of files.values()) {
        if (!this.entries.has(entry.id)) continue;
        insert.run(entry.id, entry.file, entry.stamp, JSON.stringify(entry));
      }
    });
  }

  private applyScan(files: Map<string, Entry>, errors: string[]) {
    const signature = digest([
      [...files.values()].map((r) => r.stamp),
      [...files.keys()],
      errors,
    ]);
    if (signature === this.signature) return;
    this.entries.clear();
    this.byAddress.clear();
    for (const row of files.values()) {
      if (this.entries.has(row.id) || this.byAddress.has(row.address)) {
        errors.push(row.file);
        continue;
      }
      this.entries.set(row.id, row);
      this.byAddress.set(row.address, row);
    }
    this.errors = errors;
    this.signature = signature;
    this.stamps = files;
    this.persistCache(files);
  }

  async refreshAsync() {
    const files = new Map<string, Entry>();
    const errors: string[] = [];
    for (const prefix of ["", "archive/"]) {
      const dir = join(this.dir, prefix);
      ensure((await lstat(dir)).isDirectory(), "Check the memory directory");
      const names = (await readdir(dir)).sort();
      for (const name of names) {
        if (!name.endsWith(".md")) continue;
        const file = prefix + name;
        const path = join(this.dir, file);
        try {
          const stat = await lstat(path, { bigint: true });
          ensure(stat.isFile() && stat.size < 1000000n, "Invalid memory file");
          const stamp = fileStamp(stat);
          const cached = this.stamps.get(file);
          if (cached?.stamp === stamp) {
            files.set(file, cached);
            continue;
          }
          files.set(
            file,
            buildEntry(
              file,
              !!prefix,
              stat.mtimeMs,
              stamp,
              await readFile(path, "utf8"),
              cached,
            ),
          );
        } catch {
          errors.push(file);
        }
      }
    }
    this.applyScan(files, errors);
  }

  refresh() {
    const files = new Map<string, Entry>();
    const errors: string[] = [];
    for (const prefix of ["", "archive/"]) {
      const dir = join(this.dir, prefix);
      ensure(lstatSync(dir).isDirectory(), "Check the memory directory");
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith(".md")) continue;
        const file = prefix + name;
        const path = join(this.dir, file);
        try {
          const stat = lstatSync(path, { bigint: true });
          ensure(stat.isFile() && stat.size < 1000000n, "Invalid memory file");
          const stamp = fileStamp(stat);
          const cached = this.stamps.get(file);
          if (cached?.stamp === stamp) {
            files.set(file, cached);
            continue;
          }
          files.set(
            file,
            buildEntry(
              file,
              !!prefix,
              stat.mtimeMs,
              stamp,
              readFileSync(path, "utf8"),
              cached,
            ),
          );
        } catch {
          errors.push(file);
        }
      }
    }
    this.applyScan(files, errors);
  }

  read(row: Entry) {
    const path = join(this.dir, row.file);
    ensure(lstatSync(path).isFile(), "Check the memory file");
    const data = parse(readFileSync(path, "utf8"));
    ensure(address(data.head) === row.address, "Memory changed; refresh", 409);
    return data;
  }

  text(row: Entry, shared = false) {
    if (shared && row.outline) return row.outline;
    const { head, body } = this.read(row);
    if (shared) {
      ensure(
        head.visibility === "shared" && !head.sealed_payload,
        "Select a public memory",
      );
      return body;
    }
    const sealed = head.sealed_payload;
    return sealed && !body.includes(sealed)
      ? `${body} [sealed: ${sealed}]`
      : body;
  }

  write(meta: Head, text: string, prior?: Entry) {
    const head = header.parse(meta);
    const body = contentSchema.parse(text);
    const file =
      (head.archived_at ? "archive/" : "") +
      (prior && address(prior) === address(head)
        ? prior.file.split("/").at(-1)!
        : filename(head));
    const path = join(this.dir, file);
    ensure(
      prior?.file === file || !existsSync(path),
      "A memory with that key already exists",
      409,
    );
    const data =
      "---\n" +
      Object.entries(head)
        .filter(([k, v]) => v != null && !(k === "status" && v === "confirmed"))
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
        .join("") +
      "---\n" +
      body +
      "\n";
    writeMemoryFile(path, data);
    this.stamps.delete(file);
    if (prior && prior.file !== file) {
      this.stamps.delete(prior.file);
      rmSync(join(this.dir, prior.file), { force: true });
    }
    this.refresh();
    return this.byAddress.get(address(head))!;
  }

  remove(row: Entry) {
    rmSync(join(this.dir, row.file), { force: true });
    this.refresh();
  }
}
