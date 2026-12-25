import { join, basename } from "node:path";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { ensure, uid } from "../storage/index.ts";
import type { Conversations } from "./index.ts";

export function artifactPath(this: Conversations, id: string) {
  return join(this.s.home, "artifacts", id);
}

export function saveFile(this: Conversations, conversationId: string, name: string, bytes: Buffer, generated = false) {
  this.s.need(conversationId, "conversation");
  ensure(
    bytes.length <= 20 * 1024 * 1024,
    "A single attachment cannot exceed 20 MiB",
  );
  const id = uid("file");
  writeFileSync(this.path(id), bytes, { mode: 0o600, flag: "wx" });
  return this.s.put(
    "file",
    {
      conversationId,
      title:
        basename(name)
          .replace(/[\x00-\x1f]/g, "")
          .slice(0, 128) || "附件",
      size: bytes.length,
      generated,
    },
    id,
  );
}

export function copyFile(this: Conversations, id: string, from: string, to: string) {
  const file = this.s.need(id, "file");
  ensure(
    file.conversationId === from,
    "Attachment does not belong to this conversation",
    403,
  );
  this.s.need(to, "conversation");
  const nextId = uid("file");
  copyFileSync(this.path(id), this.path(nextId));
  return this.s.put(
    "file",
    {
      conversationId: to,
      title: file.title,
      size: file.size,
      generated: !!file.generated,
    },
    nextId,
  ).id;
}

export function readFile(this: Conversations, id: string, conversationId: string) {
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
