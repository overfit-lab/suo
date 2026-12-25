import { FolderOpen, Server } from "lucide-react";
import {
  defaultProjectId,
  projectKinds,
  projectLabels,
  type ProjectKind,
} from "../../../../packages/contracts/project";
import { sshLabel } from "../../../../packages/contracts/workspace";
import type { Item, ShellSnapshot } from "../api/api";

const icons = {
  folder: FolderOpen,
  ssh: Server,
};
export function ProjectIcon({ project }: { project: Item }) {
  const Icon = icons[project.projectKind as ProjectKind];
  return <Icon aria-hidden />;
}
export function projectDetail(row: Item) {
  if (row.projectKind === "ssh")
    return sshLabel({
      target: row.target,
      port: row.port,
      user: row.user,
      folder: row.folder,
    });
  return row.directory || projectLabels[row.projectKind as ProjectKind];
}
export function groups(data: ShellSnapshot) {
  const available = new Map(
    data.projects.filter((p) => p.binding).map((p) => [p.id, p]),
  );
  function take(id: string) {
    const p = available.get(id);
    available.delete(id);
    return p ? [p] : [];
  }
  const first = take(defaultProjectId);
  const recent: Item[] = [];
  for (const conversation of [...data.conversations].sort(
    (a, b) => (b.activity ?? b.updated) - (a.activity ?? a.updated),
  )) {
    if (!conversation.archived) recent.push(...take(conversation.projectId));
    if (recent.length === 3) break;
  }
  return [
    ["", first],
    ["最近使用", recent],
    ...projectKinds.map((kind) => [
      projectLabels[kind],
      [...available.values()].filter((p) => p.projectKind === kind),
    ]),
  ] as [string, Item[]][];
}
