import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  getUploadUrl,
  ITEM_TYPE_FILE,
  ITEM_TYPE_IMAGE,
  ITEM_TYPE_VIDEO,
  ITEM_TYPE_VOICE,
  WEIXIN_CDN_BASE,
  type CdnMedia,
  type WeixinCredentials,
  type WeixinMessageItem,
} from "./ilink.ts";

const CDN_TIMEOUT_MS = 30_000;

export interface DownloadedWeixinAttachment {
  filename: string;
  bytes: Buffer;
}

export function parseAesKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === 16) return decoded;
  if (
    decoded.length === 32 &&
    /^[0-9a-fA-F]{32}$/.test(decoded.toString("ascii"))
  ) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  throw new Error("Invalid WeChat CDN AES key");
}

export function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

export function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function sniffImageExt(bytes: Buffer): string {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50) return ".png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return ".jpg";
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString("ascii") === "GIF8")
    return ".gif";
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  )
    return ".webp";
  return ".jpg";
}

function resolveMediaType(fileName: string): 1 | 2 | 3 {
  const ext = extname(fileName).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(ext)) return 1;
  if ([".mp4", ".mov", ".m4v", ".webm", ".mkv"].includes(ext)) return 2;
  return 3;
}

async function downloadCdnBytes(
  media: CdnMedia,
  hexAesKey?: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<Buffer> {
  const url =
    media.full_url?.trim() ||
    (media.encrypt_query_param
      ? `${WEIXIN_CDN_BASE}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`
      : "");
  if (!url) throw new Error("缺少微信媒体下载地址");
  const fetcher = fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(CDN_TIMEOUT_MS);
  const res = await fetcher(url, {
    method: "GET",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`CDN 下载失败 (HTTP ${res.status})`);
  const raw = Buffer.from(await res.arrayBuffer());
  const keyRaw = hexAesKey?.trim() || media.aes_key?.trim();
  if (!keyRaw) return raw;
  return decryptAesEcb(raw, parseAesKey(keyRaw));
}

export async function downloadWeixinItemMedia(
  item: WeixinMessageItem,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<DownloadedWeixinAttachment | null> {
  if (item.type === ITEM_TYPE_IMAGE && item.image_item?.media) {
    const bytes = await downloadCdnBytes(
      item.image_item.media,
      item.image_item.aeskey,
      fetchImpl,
      signal,
    );
    return { filename: `image${sniffImageExt(bytes)}`, bytes };
  }
  if (item.type === ITEM_TYPE_FILE && item.file_item?.media) {
    const bytes = await downloadCdnBytes(
      item.file_item.media,
      undefined,
      fetchImpl,
      signal,
    );
    const name = item.file_item.file_name?.trim() || item.file_name?.trim() || "file.bin";
    return { filename: basename(name), bytes };
  }
  if (item.type === ITEM_TYPE_VIDEO && item.video_item?.media) {
    const bytes = await downloadCdnBytes(
      item.video_item.media,
      undefined,
      fetchImpl,
      signal,
    );
    return { filename: "video.mp4", bytes };
  }
  if (item.type === ITEM_TYPE_VOICE && item.voice_item?.media && !item.voice_item.text) {
    const bytes = await downloadCdnBytes(
      item.voice_item.media,
      undefined,
      fetchImpl,
      signal,
    );
    return { filename: "voice.silk", bytes };
  }
  return null;
}

export async function uploadWeixinMediaItem(
  creds: Pick<WeixinCredentials, "baseUrl" | "botToken">,
  toUserId: string,
  filePath: string,
  fileName: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const plaintext = await readFile(filePath);
  const mediaType = resolveMediaType(fileName);
  const rawsize = plaintext.length;
  const rawfilemd5 = createHash("md5").update(plaintext).digest("hex");
  const aesKey = randomBytes(16);
  const aeskeyHex = aesKey.toString("hex");
  const encrypted = encryptAesEcb(plaintext, aesKey);
  const filesize = encrypted.length;
  const filekey = randomBytes(16).toString("hex");

  const uploadResp = await getUploadUrl(
    creds,
    {
      filekey,
      mediaType,
      toUserId,
      rawsize,
      rawfilemd5,
      filesize,
      aeskeyHex,
    },
    fetchImpl,
    signal,
  );
  const uploadFullUrl = uploadResp.upload_full_url?.trim();
  const uploadParam = uploadResp.upload_param?.trim();
  if (!uploadFullUrl && !uploadParam) {
    throw new Error("获取微信 CDN 上传地址失败");
  }
  const cdnUrl =
    uploadFullUrl ||
    `${WEIXIN_CDN_BASE}/upload?encrypted_query_param=${encodeURIComponent(uploadParam!)}&filekey=${encodeURIComponent(filekey)}`;

  const fetcher = fetchImpl ?? fetch;
  let downloadParam = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const timeout = AbortSignal.timeout(CDN_TIMEOUT_MS);
    const res = await fetcher(cdnUrl, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(encrypted),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.status >= 400 && res.status < 500) {
      const msg = res.headers.get("x-error-message") || (await res.text());
      throw new Error(`微信 CDN 上传失败 (HTTP ${res.status}): ${msg}`);
    }
    if (res.status === 200) {
      downloadParam = res.headers.get("x-encrypted-param") || "";
      if (downloadParam) break;
      throw new Error("微信 CDN 响应缺少 x-encrypted-param");
    }
  }
  if (!downloadParam) {
    throw new Error("微信 CDN 上传重试后仍失败");
  }

  // WeChat expects base64 of the hex string ASCII bytes.
  const cdnMedia = {
    encrypt_query_param: downloadParam,
    aes_key: Buffer.from(aeskeyHex, "utf8").toString("base64"),
    encrypt_type: 1,
  };
  if (mediaType === 1) {
    return {
      type: ITEM_TYPE_IMAGE,
      image_item: { media: cdnMedia, mid_size: filesize },
    };
  }
  if (mediaType === 2) {
    return {
      type: ITEM_TYPE_VIDEO,
      video_item: { media: cdnMedia, video_size: filesize },
    };
  }
  return {
    type: ITEM_TYPE_FILE,
    file_item: { media: cdnMedia, file_name: fileName, len: String(rawsize) },
  };
}
