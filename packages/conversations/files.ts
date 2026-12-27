import { join, basename } from "node:path";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { ensure, uid } from "../storage/index.ts";
import type { Conversations } from "./index.ts";

export function sanitizeArtifactName(name: string, fallback = "attachment") {
  const cleaned = basename(name.replaceAll("\\", "/"))
    .replace(/[\x00-\x1f\\/:*?"<>|]/g, "_")
    .trim()
    .slice(0, 128);
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : fallback;
}

/** Single source of truth for resolving an artifact's on-disk path. */
export function resolveArtifactPath(
  home: string,
  file: { id: string; diskName?: unknown },
) {
  if (typeof file.diskName === "string" && file.diskName) {
    return join(home, "artifacts", file.id, file.diskName);
  }
  return join(home, "artifacts", file.id);
}

export function artifactPath(this: Conversations, id: string) {
  const row = this.s.get(id);
  if (row?.kind === "file") {
    const resolved = resolveArtifactPath(this.s.home, row);
    if (existsSync(resolved)) return resolved;
  }
  return join(this.s.home, "artifacts", id);
}

export function saveFile(
  this: Conversations,
  conversationId: string,
  name: string,
  bytes: Buffer,
  generated = false,
) {
  this.s.need(conversationId, "conversation");
  const id = uid("file");
  const title = sanitizeArtifactName(name, "附件");
  const dir = join(this.s.home, "artifacts", id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, title), bytes, { mode: 0o600, flag: "wx" });
  return this.s.put(
    "file",
    {
      conversationId,
      title,
      diskName: title,
      size: bytes.length,
      generated,
    },
    id,
  );
}

export function copyFile(
  this: Conversations,
  id: string,
  from: string,
  to: string,
) {
  const file = this.s.need(id, "file");
  ensure(
    file.conversationId === from,
    "Attachment does not belong to this conversation",
    403,
  );
  this.s.need(to, "conversation");
  const nextId = uid("file");
  const diskName = sanitizeArtifactName(
    typeof file.diskName === "string" ? file.diskName : String(file.title || ""),
    "附件",
  );
  const dir = join(this.s.home, "artifacts", nextId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  copyFileSync(this.path(id), join(dir, diskName));
  return this.s.put(
    "file",
    {
      conversationId: to,
      title: file.title,
      diskName,
      size: file.size,
      generated: !!file.generated,
    },
    nextId,
  ).id;
}

export function readFile(
  this: Conversations,
  id: string,
  conversationId: string,
) {
  const file = this.s.need(id, "file");
  ensure(
    file.conversationId === conversationId,
    "File does not belong to this conversation",
    403,
  );
  ensure(
    file.size <= 2 * 1024 * 1024,
    "File is too large; split it into parts first",
  );
  return readFileSync(this.path(id), "utf8");
}
