import { resolveArtifactPath } from "../conversations/files.ts";
import { digest, type Store } from "../storage/index.ts";
import { approvalIsLive } from "../contracts/approvals.ts";
import type { WeixinCredentialsStore } from "./state.ts";
import { WeixinRecentTexts } from "./state.ts";
import {
  extractWeixinIds,
  ITEM_TYPE_TEXT,
  ITEM_TYPE_VOICE,
  type WeixinMessage,
  type WeixinRefMessage,
} from "./ilink.ts";
import {
  downloadWeixinItemMedia,
  type DownloadedWeixinAttachment,
} from "./media.ts";

export const WEIXIN_CONVERSATION = "main";
const MAX_CHUNK_CHARS = 1800;

export interface WeixinHost {
  s: Store;
  runtime: { credentials: WeixinCredentialsStore };
  conversations: {
    file(
      conversationId: string,
      title: string,
      bytes: Buffer,
      temporary?: boolean,
    ): { id: string };
  };
  submit(
    conversationId: string,
    input: {
      text: string;
      attachmentIds?: string[];
      clientMessageId?: string;
    },
    source: string,
  ): { messageId: string };
  decide(
    id: string,
    allow: boolean,
    hash?: string,
    expectedRevision?: number,
  ): Promise<unknown> | unknown;
}

export interface WeixinReplyPayload {
  userId: string;
  text: string;
  files: { filePath: string; fileName: string }[];
  originId?: string;
}

export function markdownToWeixinText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/```[\w-]*\n([\s\S]*?)```/g, (_m, code: string) =>
      code.trimEnd(),
    )
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string, url: string) =>
      alt ? `${alt} (${url})` : url,
    )
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function chunkWeixinText(
  text: string,
  maxChars = MAX_CHUNK_CHARS,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > maxChars) {
    let splitAt = rest.lastIndexOf("\n\n", maxChars);
    if (splitAt < Math.floor(maxChars * 0.4)) {
      splitAt = rest.lastIndexOf("\n", maxChars);
    }
    if (splitAt < Math.floor(maxChars * 0.4)) {
      splitAt = maxChars;
    }
    chunks.push(rest.slice(0, splitAt).trim());
    rest = rest.slice(splitAt).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function resolveQuoteText(
  ref: WeixinRefMessage | undefined,
  recentTexts: WeixinRecentTexts,
): string | undefined {
  if (!ref) return undefined;
  const embedded = ref.message_item?.text_item?.text?.trim();
  if (embedded) return embedded;
  const byId = recentTexts.lookup(extractWeixinIds(ref));
  if (byId) return byId;
  if (typeof ref.title === "string" && ref.title.trim()) {
    return ref.title.trim();
  }
  return "[引用了一条历史消息]";
}

export async function extractWeixinInbound(
  msg: WeixinMessage,
  recentTexts: WeixinRecentTexts,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{
  text: string;
  attachments: DownloadedWeixinAttachment[];
  notes: string[];
}> {
  const textParts: string[] = [];
  const attachments: DownloadedWeixinAttachment[] = [];
  const notes: string[] = [];
  let quoted: string | undefined;

  for (const item of msg.item_list ?? []) {
    if (item.type === ITEM_TYPE_TEXT) {
      const t = item.text_item?.text?.trim();
      if (t) textParts.push(t);
      if (!quoted && item.ref_msg) {
        quoted = resolveQuoteText(item.ref_msg, recentTexts);
      }
      continue;
    }
    if (item.type === ITEM_TYPE_VOICE && item.voice_item?.text?.trim()) {
      textParts.push(item.voice_item.text.trim());
      continue;
    }
    try {
      const downloaded = await downloadWeixinItemMedia(
        item,
        options.fetchImpl,
        options.signal,
      );
      if (downloaded) attachments.push(downloaded);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      notes.push(`[附件下载失败：${reason}]`);
    }
  }

  const body = textParts.join("\n").trim();
  if (body) {
    recentTexts.remember(extractWeixinIds(msg), body);
  }
  const fullText = [
    quoted ? `> 引用：${quoted}` : "",
    body,
    ...notes,
  ]
    .filter(Boolean)
    .join("\n")
    .trim();

  return { text: fullText, attachments, notes };
}

function approvalDecisionIntent(text: string): boolean | undefined {
  const norm = text.trim().toLowerCase();
  if (norm === "y" || norm === "同意" || norm === "批准" || norm === "允许") {
    return true;
  }
  if (norm === "n" || norm === "拒绝" || norm === "不同意" || norm === "取消") {
    return false;
  }
  return undefined;
}

export async function acceptWeixinMessage(
  core: WeixinHost,
  botId: string,
  msg: WeixinMessage,
  recentTexts: WeixinRecentTexts,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{
  directReply?: string;
  resumedApproval?: boolean;
  submittedMessageId?: string;
  duplicate?: boolean;
}> {
  const fromUserId = String(msg.from_user_id ?? "").trim();
  if (!fromUserId) return {};
  const msgId =
    String(msg.message_id || msg.client_id || msg.seq || msg.create_time_ms || "");
  const dedupeId = "wx_in_" + digest([botId, fromUserId, msgId]);
  const { s } = core;
  if (s.get(dedupeId)) return { duplicate: true };

  const { text, attachments } = await extractWeixinInbound(
    msg,
    recentTexts,
    options,
  );
  if (!text && !attachments.length) return {};

  // Handle pending approval query or decision directly in WeChat.
  if (!attachments.length) {
    if (text === "待审批") {
      s.put(
        "weixinReply",
        {
          conversationId: WEIXIN_CONVERSATION,
          userId: fromUserId,
          msgId,
          receivedAt: Date.now(),
        },
        dedupeId,
      );
      const pending = s
        .byStatus("approval", "pending")
        .filter((a) => a.conversationId === WEIXIN_CONVERSATION);
      if (!pending.length) return { directReply: "当前没有待确认的审批。" };
      const lines = pending.map(
        (a, i) => `${i + 1}. ${a.title || a.subject || "待确认操作"}`,
      );
      return {
        directReply: `待确认审批：\n${lines.join("\n")}\n\n回复「同意」或「拒绝」处理最新一条。`,
      };
    }

    const allow = approvalDecisionIntent(text);
    if (allow !== undefined) {
      const now = Date.now();
      const pending = s
        .byStatus("approval", "pending")
        .filter(
          (a) =>
            a.conversationId === WEIXIN_CONVERSATION &&
            approvalIsLive(a.expires, now),
        );
      if (pending.length > 0) {
        const target = pending[pending.length - 1];
        s.put(
          "weixinReply",
          {
            conversationId: WEIXIN_CONVERSATION,
            userId: fromUserId,
            msgId,
            receivedAt: now,
          },
          dedupeId,
        );
        try {
          await core.decide(target.id, allow, target.hash, target.revision);
          return {
            resumedApproval: allow,
            directReply: allow
              ? `已同意：${target.title || "待确认操作"}`
              : `已拒绝：${target.title || "待确认操作"}`,
          };
        } catch {
          return { directReply: "审批状态已更新，请在应用收件箱核对。" };
        }
      }
    }
  }

  const attachmentIds = attachments.map(
    (item) =>
      core.conversations.file(
        WEIXIN_CONVERSATION,
        item.filename,
        item.bytes,
        false,
      ).id,
  );

  const submittedMessageId = s.tx(() => {
    if (s.get(dedupeId)) return undefined;
    const { messageId } = core.submit(
      WEIXIN_CONVERSATION,
      {
        text: text || "[发送了附件]",
        ...(attachmentIds.length ? { attachmentIds } : {}),
        clientMessageId: dedupeId,
      },
      "weixin",
    );
    s.put(
      "weixinReply",
      {
        conversationId: WEIXIN_CONVERSATION,
        messageId,
        userId: fromUserId,
        msgId,
        receivedAt: Date.now(),
      },
      dedupeId,
    );
    return messageId;
  });

  return { submittedMessageId };
}

function findWeixinOriginUser(s: Store, messageId?: string): string | undefined {
  if (!messageId) return undefined;
  const rows = s.all("weixinReply", WEIXIN_CONVERSATION, 40);
  const match = rows.find((row) => row.messageId === messageId);
  return typeof match?.userId === "string" && match.userId
    ? match.userId
    : undefined;
}

export function resolveWeixinEventReply(
  s: Store,
  eventType: "message.done" | "approval.created",
  ref: string,
): WeixinReplyPayload | null {
  if (eventType === "message.done") {
    const msg = s.findMessage(ref);
    if (
      !msg ||
      msg.conversationId !== WEIXIN_CONVERSATION ||
      msg.role !== "assistant"
    ) {
      return null;
    }
    const triggerId =
      typeof msg.meta?.replyTo === "string" ? msg.meta.replyTo : undefined;
    const trigger = triggerId ? s.findMessage(triggerId) : undefined;
    if (!trigger || trigger.source !== "weixin") return null;
    const userId = findWeixinOriginUser(s, trigger.id);
    if (!userId) return null;

    const files: { filePath: string; fileName: string }[] = [];
    const fileIds = Array.isArray(msg.meta?.files) ? msg.meta.files : [];
    for (const id of fileIds) {
      if (typeof id !== "string" || !id) continue;
      const row = s.get(id);
      if (row?.kind !== "file" || row.conversationId !== WEIXIN_CONVERSATION) {
        continue;
      }
      files.push({
        filePath: resolveArtifactPath(s.home, row),
        fileName:
          typeof row.title === "string" && row.title.trim()
            ? row.title.trim()
            : "附件",
      });
    }
    return {
      userId,
      text: markdownToWeixinText(msg.text || ""),
      files,
      originId: msg.id,
    };
  }

  // approval.created
  const approval = s.get(ref);
  if (
    !approval ||
    approval.kind !== "approval" ||
    approval.status !== "pending" ||
    approval.conversationId !== WEIXIN_CONVERSATION ||
    !approvalIsLive(approval.expires, Date.now())
  ) {
    return null;
  }
  const details =
    approval.details && typeof approval.details === "object"
      ? (approval.details as Record<string, unknown>)
      : {};
  let triggerId: string | undefined =
    typeof details.messageId === "string" ? details.messageId : undefined;
  if (!triggerId && typeof details.taskId === "string") {
    const task = s.get(details.taskId);
    const origin =
      task?.kind === "task" && task.origin && typeof task.origin === "object"
        ? (task.origin as Record<string, unknown>)
        : undefined;
    if (typeof origin?.messageId === "string") triggerId = origin.messageId;
  }
  if (!triggerId) {
    const runId =
      typeof details.runId === "string"
        ? details.runId
        : typeof approval.runId === "string"
          ? approval.runId
          : undefined;
    const run = runId ? s.get(runId) : undefined;
    if (run?.kind === "run" && typeof run.messageId === "string") {
      triggerId = run.messageId;
    }
  }
  const trigger = triggerId ? s.findMessage(triggerId) : undefined;
  if (!trigger || trigger.source !== "weixin") return null;
  const userId = findWeixinOriginUser(s, trigger.id);
  if (!userId) return null;

  const title = String(approval.title || approval.subject || "待确认操作");
  const extra: string[] = [];
  if (typeof details.directory === "string" && details.directory.trim()) {
    extra.push(`目录：${details.directory.trim()}`);
  }
  const args =
    details.args && typeof details.args === "object"
      ? (details.args as Record<string, unknown>)
      : undefined;
  const cmd =
    typeof args?.command === "string"
      ? args.command
      : typeof args?.cmd === "string"
        ? args.cmd
        : undefined;
  if (cmd?.trim()) {
    extra.push(`命令：${cmd.trim().slice(0, 400)}`);
  } else if (Array.isArray(details.targets) && details.targets.length) {
    extra.push(
      `目标：${details.targets
        .map((t) =>
          typeof t === "string"
            ? t
            : t && typeof t === "object" && "value" in t
              ? String((t as { value?: unknown }).value ?? "")
              : String(t),
        )
        .filter(Boolean)
        .slice(0, 4)
        .join("、")}`,
    );
  }
  return {
    userId,
    text: [
      `需要你的确认：${title}`,
      ...extra,
      "",
      "回复「同意」(或 y) 批准，回复「拒绝」(或 n) 取消。",
    ].join("\n"),
    files: [],
    originId: approval.id,
  };
}
