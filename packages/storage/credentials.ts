import {
  chmodSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ensure, Problem, uid } from "./index.ts";

export const apiKey = z.string().trim().max(32768);
const credential = z
  .object({ key: apiKey.min(1), baseUrl: z.string().optional() })
  .strict();
const fileSchema = z.record(z.string(), credential);

// The server holds an exclusive lock on its data directory. Credentials live
// outside the database snapshot, artifacts and tree exported by backup.ts.
export class Credentials {
  readonly #file: string;
  #entries = new Map<string, z.infer<typeof credential>>();

  constructor(home: string) {
    this.#file = join(home, "credentials.json");
    const stat = lstatSync(this.#file, { throwIfNoEntry: false });
    if (!stat) return;
    ensure(stat.isFile(), "credentials.json 必须是普通文件");
    try {
      if (process.platform !== "win32" && stat.mode & 0o077)
        chmodSync(this.#file, 0o600);
      const saved = fileSchema.parse(
        JSON.parse(readFileSync(this.#file, "utf8")),
      );
      this.#entries = new Map(Object.entries(saved));
    } catch {
      // JSON parse errors may quote part of the input.
      throw new Problem(
        "无法读取 credentials.json，请检查文件格式和访问权限。原文件已保留。",
        500,
      );
    }
  }

  get(id: string, baseUrl?: string) {
    const saved = this.#entries.get(id);
    return saved?.baseUrl === baseUrl ? saved?.key : undefined;
  }

  set(id: string, key: string, baseUrl?: string) {
    const next = new Map(this.#entries);
    if (key) next.set(id, credential.parse({ key, baseUrl }));
    else if (!next.delete(id)) return;
    const tmp = `${this.#file}.${uid()}.tmp`;
    try {
      writeFileSync(
        tmp,
        JSON.stringify(Object.fromEntries(next), null, 2) + "\n",
        {
          flag: "wx",
          mode: 0o600,
          flush: true,
        },
      );
      renameSync(tmp, this.#file);
    } catch {
      rmSync(tmp, { force: true });
      throw new Problem(
        "无法保存密钥，请检查梭数据目录的写入权限和可用空间。",
        500,
      );
    }
    this.#entries = next;
  }
}
