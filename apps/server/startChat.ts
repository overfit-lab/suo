import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { rmSync } from "node:fs";
import { backend } from "../../packages/core/commands.ts";
import {
  createChat,
  idSchema,
  postMessage,
} from "../../packages/contracts/index.ts";
import { digest, ensure } from "../../packages/storage/index.ts";
import type { Suo } from "../../packages/core/index.ts";

const start = z.strictObject({
  chat: createChat.omit({
    prompt: true,
    mode: true,
    sourceConversationId: true,
    throughSeq: true,
  }),
  agent: z
    .strictObject({
      model: z.string().nullable().optional(),
      effort: z.string().nullable().optional(),
      permission: z.string().nullable().optional(),
    })
    .optional(),
  text: z.string(),
  clientMessageId: idSchema,
});

export function registerStartChat(
  app: FastifyInstance,
  prefix: string,
  core: Suo,
) {
  app.post(prefix + "/conversations/start", async (req) => {
    const files: { title: string; bytes: Buffer }[] = [];
    let input = req.body;
    if (req.isMultipart()) {
      for await (const part of req.parts({
        limits: { files: 12, fields: 1, fileSize: 20 * 1024 * 1024 },
      })) {
        if (part.type === "file")
          files.push({ title: part.filename, bytes: await part.toBuffer() });
        else if (part.fieldname === "request") {
          try {
            input = JSON.parse(String(part.value));
          } catch {
            ensure(false, "请核对首条消息");
          }
        }
      }
    }
    const body = start.parse(input);
    if (body.chat.backend) backend(core, body.chat.backend);
    const created: string[] = [];
    try {
      const result = core.s.once(
        "start:" + body.clientMessageId,
        { body, files: files.map((f) => [f.title, digest(f.bytes)]) },
        () => {
          const message = postMessage.parse({
            text: body.text,
            clientMessageId: body.clientMessageId,
            attachmentIds: files.map((_, i) => String(i)),
          });
          const { workspace, ...opts } = body.chat;
          const chat = core.chats.new(opts);
          if (body.agent && Object.keys(body.agent).length)
            core.chats.change(chat.id, body.agent);
          for (const file of files)
            created.push(core.chats.file(chat.id, file.title, file.bytes).id);
          if (workspace === "new")
            core.chats.chooseProject(chat.id, {
              projectId: chat.projectId,
              workspace,
            });
          return core.chats.send(chat.id, {
            ...message,
            attachmentIds: created,
          });
        },
      );
      core.scheduleDrain();
      return result;
    } catch (e) {
      for (const id of created) rmSync(core.chats.path(id), { force: true });
      throw e;
    }
  });
}
