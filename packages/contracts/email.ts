import { z } from "zod";

export const EMAIL_WAKE_MODES = ["off", "all"] as const;
export type EmailWakeMode = (typeof EMAIL_WAKE_MODES)[number];

export const EMAIL_SERVERS: Record<string, { imap: string; smtp: string }> = {
  "gmail.com": { imap: "imap.gmail.com", smtp: "smtp.gmail.com" },
  "googlemail.com": { imap: "imap.gmail.com", smtp: "smtp.gmail.com" },
  "qq.com": { imap: "imap.qq.com", smtp: "smtp.qq.com" },
  "vip.qq.com": { imap: "imap.qq.com", smtp: "smtp.qq.com" },
  "foxmail.com": { imap: "imap.qq.com", smtp: "smtp.qq.com" },
  "163.com": { imap: "imap.163.com", smtp: "smtp.163.com" },
  "126.com": { imap: "imap.126.com", smtp: "smtp.126.com" },
  "yeah.net": { imap: "imap.yeah.net", smtp: "smtp.yeah.net" },
  "aliyun.com": { imap: "imap.aliyun.com", smtp: "smtp.aliyun.com" },
  "sina.com": { imap: "imap.sina.com", smtp: "smtp.sina.com" },
  "sohu.com": { imap: "imap.sohu.com", smtp: "smtp.sohu.com" },
  "icloud.com": { imap: "imap.mail.me.com", smtp: "smtp.mail.me.com" },
  "me.com": { imap: "imap.mail.me.com", smtp: "smtp.mail.me.com" },
  "mac.com": { imap: "imap.mail.me.com", smtp: "smtp.mail.me.com" },
  "yahoo.com": { imap: "imap.mail.yahoo.com", smtp: "smtp.mail.yahoo.com" },
  "fastmail.com": { imap: "imap.fastmail.com", smtp: "smtp.fastmail.com" },
  "zoho.com": { imap: "imap.zoho.com", smtp: "smtp.zoho.com" },
  "gmx.com": { imap: "imap.gmx.com", smtp: "smtp.gmx.com" },
};

export function inferEmailHosts(username: string) {
  const domain = username.trim().split("@")[1]?.toLowerCase() ?? "";
  if (!domain) return { imap: "", smtp: "" };
  return (
    EMAIL_SERVERS[domain] ?? {
      imap: `imap.${domain}`,
      smtp: `smtp.${domain}`,
    }
  );
}

export interface EmailStatus {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  username: string;
  imapHost: string;
  smtpHost: string;
  folders: string[];
  drafts: string;
  wake: EmailWakeMode;
  passwordSource: "local" | "environment" | "none";
  lastChecked: number | null;
  lastError?: string;
}

export const emailConfigureInput = z
  .object({
    enabled: z.boolean().optional(),
    username: z.string().trim().max(254).optional(),
    imapHost: z.string().trim().max(255).optional(),
    smtpHost: z.string().trim().max(255).optional(),
    password: z.string().max(512).optional(),
    folders: z.array(z.string().trim().min(1).max(200)).min(1).max(20).optional(),
    drafts: z.string().trim().min(1).max(200).optional(),
    wake: z.enum(EMAIL_WAKE_MODES).optional(),
  })
  .strict();
export type EmailConfigureInput = z.infer<typeof emailConfigureInput>;
