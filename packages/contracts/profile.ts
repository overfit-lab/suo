export const profileFiles = { soul: "SOUL.md", user: "USER.md" } as const;
export type ProfileKey = keyof typeof profileFiles;
export type ProfileDocument = { text: string; version: string };
export const profileLimit = 6000;
export const assistantName = "梭";
