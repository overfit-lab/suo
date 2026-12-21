import { z } from "zod";
import type { Life } from "../core/life.ts";
import { id, type Expose } from "./index.ts";

export function feedTools(work: Life, expose: Expose) {
  expose(
    "feed_subscribe",
    "Subscribe to an HTTP/HTTPS RSS, Atom, JSON Feed, or webpage URL for zero-LLM delta polling.",
    {
      url: z.string().trim().min(1).max(2048).describe("Feed or webpage URL"),
      title: z.string().trim().max(120).optional().describe("Optional display title"),
      intervalSeconds: z
        .number()
        .min(5)
        .max(86400)
        .optional()
        .describe("Polling interval in seconds (default 900)"),
    },
    (args, signal) => work.feeds.subscribe(args, signal),
  );

  expose(
    "feed_unsubscribe",
    "Remove a feed subscription by feed ID or URL.",
    {
      id: z.string().trim().min(1).max(2048).describe("Feed ID or URL"),
    },
    (args) => work.feeds.unsubscribe(args.id),
  );

  expose(
    "feed_list",
    "List all subscribed feeds with status and latest item metadata.",
    {},
    () => ({ feeds: work.feeds.list() }),
    { read: true },
  );

  expose(
    "feed_read",
    "Read recent persisted items from one or all subscribed feeds.",
    {
      feedId: id.optional().describe("Optional feed ID to filter by"),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (args) => ({ items: work.feeds.readItems(args.feedId, args.limit) }),
    { read: true },
  );

  expose(
    "feed_read_article",
    "Read sanitized plain-text body of a persisted feed item by (feedId, itemId). Never accepts arbitrary URLs.",
    {
      feedId: id.describe("Subscribed feed ID"),
      itemId: z.string().trim().min(1).max(300).describe("Persisted item ID"),
      maxChars: z.number().int().min(1).max(12000).optional(),
      offset: z.number().int().min(0).optional(),
    },
    (args, signal) =>
      work.feeds.readArticle(
        args.feedId,
        args.itemId,
        { maxChars: args.maxChars, offset: args.offset },
        signal,
      ),
    { read: true },
  );

  expose(
    "feed_poll",
    "Check one or all subscribed feeds now and return newly discovered items.",
    {
      feedId: id.optional().describe("Optional feed ID to check"),
    },
    async (args, signal) => {
      const newItems = await work.feeds.poll(args.feedId, { force: true }, signal);
      return { newItems, count: newItems.length };
    },
    { read: true },
  );
}
