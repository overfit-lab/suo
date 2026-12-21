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

export const projectKinds = ["folder", "ssh"] as const;
export type ProjectKind = (typeof projectKinds)[number];
export const projectLabels: Record<ProjectKind, string> = {
  folder: "本机目录",
  ssh: "SSH 目录",
};

export function projectDefaults(projectKind: ProjectKind) {
  return {
    projectKind,
    proactive: "do" as const,
  };
}

export const defaultProjectFields = {
  ...projectDefaults("folder"),
  title: defaultProjectSettings.title,
  quotaMB: defaultProjectSettings.quotaMB,
};
