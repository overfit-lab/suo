import { resolveArtifactPath } from "../conversations/files.ts";
import { digest, type Store } from "../storage/index.ts";
import type {
  QqHost,
  QqIncoming,
  QqOutgoingMedia,
  QqStoredConfig,
} from "./types.ts";
import {
  approvalList,
  approvalReminder,
  pendingApproval,
  QQ_APPROVAL_QUERY,
} from "./approvals.ts";
import { downloadQqAttachments, qqMediaFileType } from "./media.ts";

// Every account belongs to the same person. Only the return address varies.
export const QQ_CONVERSATION = "main";
export type QqDelivery = {
  type: "message.done" | "approval.created" | "query";
  ref: string;
  response?: string;
};

export async function acceptQqMessage(
  core: QqHost,
  config: QqStoredConfig,
  incoming: QqIncoming,
  now = incoming.receivedAt,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<QqDelivery | undefined> {
  const { appId, sandbox } = config;
  const { openid, msgId, text, receivedAt } = incoming;
  const attachments = incoming.attachments ?? [];
  const clientMessageId = "qq_reply_" + digest([appId, sandbox, openid, msgId]);
  const { s } = core;
  if (s.get(clientMessageId)) return;
  const decision =
    !attachments.length && incoming.refMsgIdx && /^[yn]$/i.test(text);
  const query = (!attachments.length && text === QQ_APPROVAL_QUERY) || !!decision;
  let attachmentIds: string[] = [];
  let submitText = text;
  if (!query && attachments.length) {
    const { downloaded, failed } = await downloadQqAttachments(attachments, {
      fetchImpl: options.fetchImpl,
    });
    if (s.get(clientMessageId)) return;
    attachmentIds = downloaded.map(
      (item) =>
        core.conversations.file(
          QQ_CONVERSATION,
          item.filename,
          item.bytes,
          false,
        ).id,
    );
    if (failed.length) {
      const notes = failed.map(
        (item) => `[附件下载失败：${item.filename}（${item.reason}）]`,
      );
      submitText = [submitText, ...notes].filter(Boolean).join("\n");
    }
    if (!submitText && !attachmentIds.length) return;
  }
  const accepted = s.tx(() => {
    if (s.get(clientMessageId)) return;
    const messageId = query
      ? undefined
      : core.submit(
          QQ_CONVERSATION,
          {
            text: submitText,
            ...(attachmentIds.length ? { attachmentIds } : {}),
            clientMessageId,
          },
          "qq",
        ).messageId;
    s.put(
      "qqReply",
      {
        conversationId: QQ_CONVERSATION,
        messageId,
        appId,
        sandbox,
        openid,
        msgId,
        receivedAt,
        seq: 0,
      },
      clientMessageId,
    );
    return query;
  });
  if (!accepted) return;
  const delivery: QqDelivery = { type: "query", ref: clientMessageId };
  if (!decision) return delivery;
  const allow = text.toLowerCase() === "y";
  const matches = s
    .byStatus("approval", "pending")
    .map((a) => {
      const sent = s.get("qq_sent_" + a.id);
      if (
        sent?.kind !== "qqSent" ||
        sent.refMsgIdx !== incoming.refMsgIdx ||
        sent.approvalHash !== a.hash ||
        sent.approvalRevision !== a.revision
      )
        return;
      const target = prepareQqReply(
        s,
        { type: "approval.created", ref: a.id },
        config,
        now,
      );
      if (target?.openid !== openid) return;
      return { approval: a, originId: target.originId };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (matches.length !== 1)
    return { ...delivery, response: "引用无效或申请已失效，请查看收件箱。" };
  const [{ approval, originId }] = matches;
  // The user's approval reply is a fresh inbound C2C message, granting a new
  // 60-minute window and 4 passive replies for subsequent messages on this turn.
  s.patch(originId, { activeReplyId: clientMessageId });
  try {
    await core.decide(approval.id, allow, approval.hash, approval.revision);
    delivery.response = allow ? "已批准本次操作。" : "已拒绝本次操作。";
  } catch {
    delivery.response = "请在收件箱核对审批状态和执行结果。";
  }
  return delivery;
}

function resolveReplyMedia(s: Store, fileIds: unknown): QqOutgoingMedia[] {
  if (!Array.isArray(fileIds)) return [];
  const media: QqOutgoingMedia[] = [];
  for (const id of fileIds) {
    if (typeof id !== "string" || !id) continue;
    const file = s.get(id);
    if (file?.kind !== "file" || file.conversationId !== QQ_CONVERSATION)
      continue;
    const fileName =
      typeof file.title === "string" && file.title.trim()
        ? file.title.trim()
        : "附件";
    media.push({
      fileType: qqMediaFileType(fileName),
      filePath: resolveArtifactPath(s.home, file),
      fileName,
    });
  }
  return media;
}

function replyContent(
  s: Store,
  { type, ref, response }: QqDelivery,
  now: number,
) {
  if (type === "approval.created") {
    const approval = s.get(ref);
    if (pendingApproval(approval, now)) return approvalReminder(s, approval);
    return;
  }
  if (type === "query")
    return { messageId: undefined, text: response ?? approvalList(s, now) };
  const message = s.findMessage(ref);
  if (
    message?.conversationId !== QQ_CONVERSATION ||
    message.role === "user" ||
    message.meta.taskReport ||
    !message.meta.replyTo
  )
    return;
  const media = resolveReplyMedia(s, message.meta.files);
  return { messageId: String(message.meta.replyTo), text: message.text, media };
}

function taskOriginMessageId(s: Store, ref: unknown) {
  const id =
    ref && typeof ref === "object" && "id" in ref
      ? (ref as { id?: unknown }).id
      : undefined;
  const task = typeof id === "string" ? s.get(id) : undefined;
  return task?.kind === "task" &&
    task.conversationId === QQ_CONVERSATION &&
    task.origin?.type === "conversation" &&
    typeof task.origin.messageId === "string"
    ? task.origin.messageId
    : undefined;
}

function taskReportOrigin(s: Store, startId: string) {
  let messageId = startId;
  let taskReport = false;
  const visited = new Set<string>();
  while (true) {
    const parent = s.findMessage(messageId);
    const report = parent?.meta.taskReport;
    if (!report) return { messageId, taskReport };
    if (
      parent?.conversationId !== QQ_CONVERSATION ||
      parent.role !== "system" ||
      parent.source !== "automation" ||
      visited.has(messageId) ||
      !Array.isArray(report) ||
      !report.length
    )
      return;
    visited.add(messageId);
    const source = taskOriginMessageId(s, report[0]);
    if (
      !source ||
      report.some((ref) => taskOriginMessageId(s, ref) !== source)
    )
      return;
    messageId = source;
    taskReport = true;
  }
}

export function prepareQqReply(
  s: Store,
  delivery: QqDelivery,
  config: QqStoredConfig,
  now: number,
) {
  const content = replyContent(s, delivery, now);
  const media = content && "media" in content ? (content.media ?? []) : [];
  if (!content || (!content.text.trim() && !media.length)) return;
  const { text } = content;
  const resolved = content.messageId
    ? taskReportOrigin(s, content.messageId)
    : { messageId: undefined, taskReport: false };
  if (!resolved) return;
  const { messageId, taskReport } = resolved;
  let id = delivery.ref;
  if (messageId) {
    const request = s.findMessage(messageId);
    if (
      request?.conversationId !== QQ_CONVERSATION ||
      request.source !== "qq" ||
      request.role !== "user" ||
      typeof request.meta.clientMessageId !== "string" ||
      !request.meta.clientMessageId
    )
      return;
    id = request.meta.clientMessageId;
  }
  const reply = s.get(id);
  if (
    reply?.kind !== "qqReply" ||
    reply.messageId !== messageId ||
    !config.enabled ||
    reply.appId !== config.appId ||
    reply.sandbox !== config.sandbox ||
    !config.allowedUsers.includes(reply.openid)
  )
    return;
  const active =
    typeof reply.activeReplyId === "string"
      ? s.get(reply.activeReplyId)
      : undefined;
  const target =
    active?.kind === "qqReply" &&
    active.appId === reply.appId &&
    active.sandbox === reply.sandbox &&
    active.openid === reply.openid
      ? active
      : reply;
  const { openid, msgId, receivedAt } = target;
  return {
    id: target.id,
    originId: reply.id,
    openid,
    msgId,
    receivedAt,
    messageId,
    text,
    media,
    taskReport,
  };
}

export type QqReply = NonNullable<ReturnType<typeof prepareQqReply>>;

export function nextQqSequence(s: Store, reply: QqReply): number {
  const row = s.need(reply.id, "qqReply");
  const seq = row.seq + 1;
  s.patch(row.id, { seq }, row.revision);
  return seq;
}
