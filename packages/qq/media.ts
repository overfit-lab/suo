import { basename, extname } from "node:path";
import type { QqAttachment, QqMediaFileType } from "./types.ts";

export const MAX_QQ_ATTACHMENTS = 12;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** QQ 开放平台各媒体类型上传上限（与官方 SDK 一致）。 */
const QQ_MEDIA_MAX_BYTES: Record<QqMediaFileType, number> = {
  1: 30 * 1024 * 1024,
  2: 100 * 1024 * 1024,
  3: 20 * 1024 * 1024,
  4: 100 * 1024 * 1024,
};

export function qqMaxUploadBytes(fileType: QqMediaFileType) {
  return QQ_MEDIA_MAX_BYTES[fileType];
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const VIDEO_EXTS = new Set([".mp4"]);
const VOICE_EXTS = new Set([".silk"]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/bmp": ".bmp",
  "video/mp4": ".mp4",
  "audio/silk": ".silk",
  "audio/wav": ".wav",
  "audio/mpeg": ".mp3",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/csv": ".csv",
  "application/json": ".json",
  "application/zip": ".zip",
};

export function sanitizeQqFileName(name: string, fallback = "附件") {
  const cleaned = basename(name)
    .replace(/[\x00-\x1f\\/:*?"<>|]/g, "_")
    .trim()
    .slice(0, 128);
  return cleaned || fallback;
}

export function qqMediaFileType(filename: string): QqMediaFileType {
  const ext = extname(filename).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 1;
  if (VIDEO_EXTS.has(ext)) return 2;
  if (VOICE_EXTS.has(ext)) return 3;
  return 4;
}

export function normalizeAttachmentUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const candidate = trimmed.startsWith("//") ? "https:" + trimmed : trimmed;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function inferAttachmentFilename(
  filename: unknown,
  url: string,
  contentType: string,
): string {
  if (typeof filename === "string" && filename.trim())
    return sanitizeQqFileName(filename);
  try {
    const pathname = new URL(url).pathname;
    const base = basename(pathname);
    if (base && base !== "/" && base.includes("."))
      return sanitizeQqFileName(base);
  } catch {}
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = MIME_TO_EXT[mime] ?? "";
  const stem = mime.startsWith("image/")
    ? "image"
    : mime.startsWith("video/")
      ? "video"
      : mime.startsWith("audio/")
        ? "audio"
        : "file";
  return `${stem}${ext}`;
}

export function normalizeSdkAttachments(raw: unknown): QqAttachment[] {
  if (!Array.isArray(raw)) return [];
  const result: QqAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const url = normalizeAttachmentUrl(record.url);
    if (!url) continue;
    const contentType =
      typeof record.content_type === "string" ? record.content_type.trim() : "";
    const filename = inferAttachmentFilename(record.filename, url, contentType);
    const size =
      typeof record.size === "number" && Number.isFinite(record.size)
        ? record.size
        : undefined;
    result.push({
      url,
      contentType,
      filename,
      ...(size !== undefined ? { size } : {}),
    });
    if (result.length >= MAX_QQ_ATTACHMENTS) break;
  }
  return result;
}

export interface DownloadedQqAttachment {
  filename: string;
  bytes: Buffer;
}

export interface FailedQqAttachment {
  filename: string;
  reason: string;
}

export async function downloadQqAttachments(
  attachments: QqAttachment[],
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<{
  downloaded: DownloadedQqAttachment[];
  failed: FailedQqAttachment[];
}> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const downloaded: DownloadedQqAttachment[] = [];
  const failed: FailedQqAttachment[] = [];
  for (const att of attachments.slice(0, MAX_QQ_ATTACHMENTS)) {
    try {
      const url = normalizeAttachmentUrl(att.url);
      if (!url) throw new Error("附件链接无效");
      const response = await fetchImpl(url, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      downloaded.push({ filename: att.filename, bytes });
    } catch (error) {
      failed.push({
        filename: att.filename,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { downloaded, failed };
}
