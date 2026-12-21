import { z } from "zod";
import type { Life } from "../core/life.ts";
import type { Expose } from "./index.ts";

export function emailTools(work: Life, expose: Expose) {
  const status = work.email.status();
  if (!status.enabled || !status.configured) return;

  expose(
    "email_list_folders",
    "List configured IMAP folders, all available mailbox folders, and the drafts destination.",
    {},
    () => work.email.listFolders(),
    { read: true },
  );

  expose(
    "email_search",
    "Search a configured IMAP folder for text, newest first, returning message handles and metadata.",
    {
      folder: z
        .string()
        .trim()
        .max(200)
        .optional()
        .describe("Configured folder name or ID; defaults to first configured folder"),
      query: z.string().trim().max(500).default(""),
      limit: z.number().int().min(1).max(50).default(20),
    },
    (args) => work.email.searchMailbox(args.folder, args.query, args.limit),
    { read: true },
  );

  expose(
    "email_read",
    "Read full plain text and attachment list of an email by handle without marking it read.",
    {
      id: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("Message handle returned by email_search"),
    },
    (args) => work.email.readMessage(args.id),
    { read: true },
  );

  expose(
    "email_mark_read",
    "Mark an email message read (or unread with read=false).",
    {
      id: z.string().trim().min(1).max(200).describe("Message handle"),
      read: z.boolean().default(true),
    },
    (args) => work.email.markRead(args.id, args.read),
    { effect: "change" },
  );

  expose(
    "email_move_folder",
    "Move an email message to another configured IMAP folder.",
    {
      id: z.string().trim().min(1).max(200).describe("Message handle"),
      destination: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("Destination folder name or ID from email_list_folders"),
    },
    (args) => work.email.moveFolder(args.id, args.destination),
    { effect: "change" },
  );

  expose(
    "email_create_draft",
    "Save a plain-text email draft into the mailbox drafts folder without sending it.",
    {
      to: z.string().trim().max(254).optional().describe("Recipient email address"),
      cc: z.string().trim().max(254).optional().describe("Optional CC email address"),
      subject: z.string().max(500).optional(),
      body: z.string().min(1).max(50000),
      replyTo: z
        .string()
        .trim()
        .max(200)
        .optional()
        .describe("Optional message handle to reply to"),
    },
    (args) => work.email.createDraft(args),
    { effect: "change" },
  );

  expose(
    "email_send",
    "Send a plain-text email over SMTP. Always requires owner confirmation.",
    {
      to: z.string().trim().min(1).max(254).describe("Recipient email address"),
      cc: z.string().trim().max(254).optional().describe("Optional CC email address"),
      subject: z.string().max(500),
      body: z.string().min(1).max(50000),
    },
    (args) => work.email.sendEmail(args),
    {
      effect: "send",
      approval: (args) => `发送邮件给 ${args.to}`,
    },
  );
}
