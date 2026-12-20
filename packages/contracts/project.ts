export function canChooseProject(chat: { id: string; [key: string]: any }) {
  return (
    chat.id !== "main" &&
    !chat.lastSeq &&
    !chat.historyRevision &&
    !chat.archived &&
    !chat.delegatedTask &&
    !chat.origin &&
    chat.mode !== "fork" &&
    !chat.shared
  );
}
export const defaultProjectId = "project_default";
export const defaultProjectSettings = {
  title: "默认项目",
  folder: "workspace",
  quotaMB: 1024,
  bytesPerMB: 1024 * 1024,
} as const;

export function isDirectoryProject(kind: string) {
  return kind === "folder" || kind === "ssh";
}
export const projectKinds = [
  "folder",
  "ssh",
  "browser",
  "desktop",
  "space",
] as const;
export type ProjectKind = (typeof projectKinds)[number];
export const projectLabels: Record<ProjectKind, string> = {
  folder: "本机目录",
  ssh: "SSH 目录",
  browser: "浏览器",
  desktop: "桌面",
  space: "共享空间",
};

export function projectDefaults(projectKind: ProjectKind) {
  return {
    projectKind,
    proactive: isDirectoryProject(projectKind) ? "do" : "off",
  };
}

export const defaultProjectFields = {
  ...projectDefaults("folder"),
  title: defaultProjectSettings.title,
  quotaMB: defaultProjectSettings.quotaMB,
};
