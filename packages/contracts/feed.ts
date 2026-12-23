import { z } from "zod";

export const feedSourceTypes = ["rss", "atom", "json", "html"] as const;
export type FeedSourceType = (typeof feedSourceTypes)[number];

export interface FeedEnclosure {
  url: string;
  type?: string;
  length?: number;
}

export interface FeedItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  published: string;
  seenAt: number;
  enclosure?: FeedEnclosure;
}

export interface FeedSubscription {
  id: string;
  url: string;
  title: string;
  sourceType: FeedSourceType | null;
  intervalSeconds: number;
  created: number;
  lastChecked: number | null;
  lastError: string | null;
  discoveredFrom?: string;
  itemCount: number;
  latest: FeedItem | null;
}

export interface FeedSubscribeResult {
  subscribed: FeedSubscription;
  already?: boolean;
  discoveredFrom?: string;
  warning?: string;
}

export interface FeedArticleResult {
  ok: true;
  provenance: "external_feed";
  untrusted: true;
  trustNotice: string;
  feedId: string;
  feedTitle: string;
  itemId: string;
  title: string;
  link: string;
  finalUrl: string;
  contentType: string;
  content: string;
  offset: number;
  returnedChars: number;
  totalChars: number;
  truncated: boolean;
  nextOffset: number | null;
}

export const feedSubscribeInput = z
  .object({
    url: z.string().trim().min(1).max(2048),
    title: z.string().trim().max(120).optional(),
    intervalSeconds: z.number().min(5).max(86400).optional(),
    seedExisting: z.boolean().optional(),
  })
  .strict();

export const feedUpdateInput = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    intervalSeconds: z.number().min(5).max(86400).optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.url !== undefined ||
      d.title !== undefined ||
      d.intervalSeconds !== undefined,
    "Provide at least one field to update",
  );
