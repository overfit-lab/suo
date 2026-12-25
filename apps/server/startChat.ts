import { rmSync } from "node:fs";
import { backend } from "../../packages/core/commands.ts";
import { startConversationInput } from "../../packages/contracts/conversation.ts";
import { postMessage } from "../../packages/contracts/index.ts";
import { digest, ensure } from "../../packages/storage/index.ts";
import type { Suo } from "../../packages/core/index.ts";
import type { Api } from "./http.ts";

export function registerStartChat(api: Api, core: Suo) {
  api.route(
    "POST",
    "/conversations/start",
    async ({ req }) => {
      const files: { title: string; bytes: Buffer }[] = [];
      let input: unknown = req.body;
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
      const body = startConversationInput.parse(input);
      if (body.conversation.backend) backend(core, body.conversation.backend);
      const prepared = await core.conversations.prepareIsolated(
        body.conversation,
      );
      const created: string[] = [];
      let usedPrepared = false;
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
            const conversation = core.conversations.new(
              body.conversation,
              "owner",
              prepared,
            );
            usedPrepared = true;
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
        if (prepared && !usedPrepared)
          core.workspaces.release(prepared.workspaceId);
        core.scheduleDrain();
        return result;
      } catch (error) {
        if (prepared) core.workspaces.release(prepared.workspaceId);
        for (const id of created)
          rmSync(core.conversations.path(id), { force: true });
        throw error;
      }
    },
    { idempotent: false },
  );
}
