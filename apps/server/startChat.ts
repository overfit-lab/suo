import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { rmSync } from "node:fs";
import { backend } from "../../packages/core/commands.ts";
import {
  createConversation,
  idSchema,
  postMessage,
} from "../../packages/contracts/index.ts";
import { digest, ensure } from "../../packages/storage/index.ts";
import type { Suo } from "../../packages/core/index.ts";

const start = z.strictObject({
  conversation: createConversation,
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
    if (body.conversation.backend) backend(core, body.conversation.backend);
    const created: string[] = [];
    try {
      const result = core.s.once(
        "start:" + body.clientMessageId,
        { body, files: files.map((file) => [file.title, digest(file.bytes)]) },
        () => {
          const message = postMessage.parse({
            text: body.text,
            clientMessageId: body.clientMessageId,
            attachmentIds: files.map((_, index) => String(index)),
          });
          const conversation = core.conversations.new(body.conversation);
          if (body.agent && Object.keys(body.agent).length)
            core.conversations.change(conversation.id, body.agent);
          for (const file of files)
            created.push(
              core.conversations.file(
                conversation.id,
                file.title,
                file.bytes,
              ).id,
            );
          return core.conversations.send(conversation.id, {
            ...message,
            attachmentIds: created,
          });
        },
      );
      core.scheduleDrain();
      return result;
    } catch (error) {
      for (const id of created)
        rmSync(core.conversations.path(id), { force: true });
      throw error;
    }
  });
}
