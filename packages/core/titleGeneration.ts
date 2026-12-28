import { mainConversationId } from "../contracts/index.ts";
import { resolveUtilityModel } from "../context/modelSettings.ts";
import type { Life } from "./life.ts";

const TITLE_SYSTEM_PROMPT = [
  "根据首轮对话生成一个简短准确的对话标题。",
  "要求：",
  "- 跟随用户使用的语言（中文控制在 16 字以内，英文控制在 6 个词以内）。",
  "- 直接输出标题正文，省略引号、书名号、序号、前缀和句尾标点。",
].join("\n");

const MAX_SNIPPET_CHARS = 600;
const MAX_TITLE_CHARS = 48;

export function cleanGeneratedTitle(raw: string): string {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  if (!firstLine) return "";
  let cleaned = firstLine.replace(/^(?:标题|title)\s*[:：]\s*/i, "");
  let prev = "";
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned
      .replace(/[。！!？?；;，,]+$/g, "")
      .replace(/^["'“”‘’「」『』《》`]+|["'“”‘’「」『』《》`]+$/g, "")
      .trim();
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length > MAX_TITLE_CHARS) {
    cleaned = cleaned.slice(0, MAX_TITLE_CHARS).trim();
  }
  return cleaned;
}

export function buildTitleInput(
  userText: string,
  assistantText: string,
): string {
  const user = userText.trim().slice(0, MAX_SNIPPET_CHARS);
  const assistant = assistantText.trim().slice(0, MAX_SNIPPET_CHARS);
  const parts: string[] = [];
  if (user) parts.push(`用户：${user}`);
  if (assistant) parts.push(`助手：${assistant}`);
  return parts.join("\n\n");
}

export async function generateConversationTitle(
  work: Life,
  opts: {
    conversationId: string;
    messageId: string;
    userText: string;
    assistantText: string;
    fallbackBackend: string;
  },
): Promise<boolean> {
  if (work.closed || opts.conversationId === mainConversationId) return false;
  const conversation = work.s.get(opts.conversationId);
  if (
    !conversation ||
    conversation.archived ||
    conversation.titleSource !== opts.messageId
  ) {
    return false;
  }
  const utilityBackend = resolveUtilityModel(
    work.s.prefs(),
    opts.fallbackBackend,
  );
  if (!utilityBackend) return false;
  const input = buildTitleInput(opts.userText, opts.assistantText);
  if (!input) return false;
  let raw: string | null = null;
  try {
    raw = await work.runtime.completeUtility({
      backend: utilityBackend,
      systemPrompt: TITLE_SYSTEM_PROMPT,
      input,
      maxTokens: 64,
      timeoutMs: 15_000,
    });
  } catch {
    return false;
  }
  if (!raw || work.closed) return false;
  const title = cleanGeneratedTitle(raw);
  if (!title) return false;
  return work.s.tx(() => {
    const latest = work.s.get(opts.conversationId);
    if (
      !latest ||
      latest.archived ||
      latest.titleSource !== opts.messageId ||
      latest.title === title
    ) {
      return false;
    }
    work.s.patch(opts.conversationId, { title });
    return true;
  });
}
